// core/test/visibility.test.ts
import { test, expect, describe } from 'bun:test'
import { join, basename, dirname } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { realpath } from 'node:fs/promises'
import { symlinkSync, chmodSync, appendFileSync, rmSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import {
    resolveVisibility,
    resolveFolderVisibility,
    isVisibleToChat,
    isVisibleToDaemon,
    buildDenyPaths,
    resolveDenyPlan,
    VisibilityUndeterminedError,
    buildManagedSettingsDeny,
    absDenyPaths,
    denyPathSet,
    type DenyEntry,
    isDeniedPath,
    MAX_WALK_ENTRIES,
    sandboxDenyRead,
    gitHistoryPaths,
    sandboxFailIfUnavailable,
    buildSandboxDenyPaths,
} from '../src/visibility'
import { ownerTokenDenyPath } from '../src/ownerToken'
import { runRecordPath } from '../src/runRegistry'
import { setFolderVisibility } from '../src/settings'
import { readFolderVisibilityResult } from '../src/folderVisibility'
import { readNote } from '../src/files'
import { readDeniedIn } from '../src/readDenied'
import { resolveVisibilityGate } from '../src/agentBackends/visibilityGate'
import { gateCliArgs } from '../src/visibilityCliGate'
import { makeVault, tempDir } from './helpers'
import {
    readVaultSettingsDoc,
    VaultSettingsParseError,
} from '../../memory/src/vaultSettings'

// --- resolveVisibility (files) ---

test("resolveVisibility: absence with no folder rules inherits to 'all'", () => {
    expect(resolveVisibility('notes/a.md', undefined, {})).toBe('all')
})

test("resolveVisibility: absence inherits the nearest ancestor folder's setting", () => {
    const folders = { 'notes/private': 'hidden' as const }
    expect(resolveVisibility('notes/private/a.md', undefined, folders)).toBe(
        'hidden',
    )
})

test('resolveVisibility: nearest ancestor wins over a shallower one', () => {
    const folders = {
        notes: 'hidden' as const,
        'notes/private': 'chat-only' as const,
    }
    expect(resolveVisibility('notes/private/a.md', undefined, folders)).toBe(
        'chat-only',
    )
    // A sibling file directly under the shallower folder still inherits the shallow rule.
    expect(resolveVisibility('notes/b.md', undefined, folders)).toBe('hidden')
})

test("resolveVisibility: explicit file value overrides an ancestor folder's rule", () => {
    const folders = { 'notes/private': 'hidden' as const }
    expect(resolveVisibility('notes/private/a.md', 'all', folders)).toBe('all')
    expect(resolveVisibility('notes/private/a.md', 'chat-only', folders)).toBe(
        'chat-only',
    )
})

test('resolveVisibility: explicit file value wins even with no folder rules at all', () => {
    expect(resolveVisibility('a.md', 'hidden', {})).toBe('hidden')
})

test("resolveVisibility: a root-level file with no ancestors inherits 'all'", () => {
    expect(resolveVisibility('a.md', undefined, { notes: 'hidden' })).toBe(
        'all',
    )
})

test('resolveVisibility: a file re-resolves instantly when its path moves in/out of a restricted folder', () => {
    const folders = { private: 'hidden' as const }
    // Same file, before the move (outside the restricted folder):
    expect(resolveVisibility('a.md', undefined, folders)).toBe('all')
    // ...and after being moved into it (no stamping/migration — just a new path):
    expect(resolveVisibility('private/a.md', undefined, folders)).toBe('hidden')
    // ...and moved back out:
    expect(resolveVisibility('a.md', undefined, folders)).toBe('all')
})

// --- resolveFolderVisibility (dirs) ---

test("resolveFolderVisibility: a folder's own entry wins over its parent's", () => {
    const folders = {
        notes: 'hidden' as const,
        'notes/private': 'chat-only' as const,
    }
    expect(resolveFolderVisibility('notes/private', folders)).toBe('chat-only')
})

test('resolveFolderVisibility: inherits from an ancestor when it has no entry of its own', () => {
    const folders = { notes: 'hidden' as const }
    expect(resolveFolderVisibility('notes/private', folders)).toBe('hidden')
})

test("resolveFolderVisibility: 'all' when neither it nor any ancestor has a rule", () => {
    expect(resolveFolderVisibility('notes/private', {})).toBe('all')
})

// --- channel predicates ---

test("isVisibleToChat: true for 'all' and 'chat-only', false for 'hidden'", () => {
    expect(isVisibleToChat('all')).toBe(true)
    expect(isVisibleToChat('chat-only')).toBe(true)
    expect(isVisibleToChat('hidden')).toBe(false)
})

test("isVisibleToDaemon: true only for 'all'", () => {
    expect(isVisibleToDaemon('all')).toBe(true)
    expect(isVisibleToDaemon('chat-only')).toBe(false)
    expect(isVisibleToDaemon('hidden')).toBe(false)
})

// --- buildDenyPaths (I/O: walks a real vault + settings.yaml) ---
//
// `vault` (from makeVault) is a raw mkdtemp path, which on macOS can itself sit behind a
// symlink (/tmp, /var → /private/...). buildDenyPaths canonicalizes internally (the SDK's own
// tools report canonical paths — see chat.ts's comment on the same issue, found by the
// visibility-controls Step-0 spike), so `.abs` is compared against the REALPATH of the vault,
// not the raw one, or this test would flake exactly the way the live chat test first did.

async function realVault(vault: string): Promise<string> {
    return realpath(vault)
}

/** An entry's {rel, abs} only. These assertions are about WHICH files are denied and under what
 *  canonical path; `aliases` (the other absolute spellings of the same file) is asserted on its
 *  own below. Every vault here is a macOS tmpdir, so `/var/…` vs `/private/var/…` gives all of
 *  them an alias. */
function pair(e: DenyEntry): { rel: string; abs: string } {
    return { rel: e.rel, abs: e.abs }
}

test('buildDenyPaths: empty vault with no visibility rules denies nothing', async () => {
    const vault = makeVault({ 'a.md': '# A\n' })
    expect(await buildDenyPaths(vault, 'chat')).toEqual([])
    expect(await buildDenyPaths(vault, 'daemon')).toEqual([])
})

test("buildDenyPaths: 'hidden' file denies for both channels; 'chat-only' denies only the daemon", async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
        'draft.md': '---\nvisibility: chat-only\n---\n# Draft\n',
        'public.md': '# Public\n',
    })
    const root = await realVault(vault)
    const chatDeny = await buildDenyPaths(vault, 'chat')
    const daemonDeny = await buildDenyPaths(vault, 'daemon')
    expect(chatDeny.map(pair)).toEqual([
        { rel: 'secret.md', abs: join(root, 'secret.md') },
    ])
    expect(
        [...daemonDeny].sort((a, b) => a.rel.localeCompare(b.rel)).map(pair),
    ).toEqual(
        [
            { rel: 'draft.md', abs: join(root, 'draft.md') },
            { rel: 'secret.md', abs: join(root, 'secret.md') },
        ].sort((a, b) => a.rel.localeCompare(b.rel)),
    )
})

test('buildDenyPaths: folder-level rule cascades to files with no explicit visibility', async () => {
    const vault = makeVault({
        'private/a.md': '# A\n',
        'private/b.md': '# B\n',
        'public.md': '# Public\n',
    })
    await setFolderVisibility(vault, 'private', 'hidden')
    const root = await realVault(vault)
    const denied = await buildDenyPaths(vault, 'chat')
    expect(
        [...denied].sort((a, b) => a.rel.localeCompare(b.rel)).map(pair),
    ).toEqual(
        [
            { rel: 'private/a.md', abs: join(root, 'private/a.md') },
            { rel: 'private/b.md', abs: join(root, 'private/b.md') },
        ].sort((a, b) => a.rel.localeCompare(b.rel)),
    )
})

test('buildDenyPaths: an explicit file override inside a hidden folder is honored (not denied)', async () => {
    const vault = makeVault({
        'private/a.md': '# A\n',
        'private/exposed.md': '---\nvisibility: all\n---\n# Exposed\n',
    })
    await setFolderVisibility(vault, 'private', 'hidden')
    const root = await realVault(vault)
    const denied = await buildDenyPaths(vault, 'chat')
    expect(denied.map(pair)).toEqual([
        { rel: 'private/a.md', abs: join(root, 'private/a.md') },
    ])
})

test('buildDenyPaths: includes .daemon memory notes (ordinary vault files under the same frontmatter path)', async () => {
    const vault = makeVault({
        '.daemon/memory/note.md': '---\nvisibility: hidden\n---\nSome memory\n',
    })
    const root = await realVault(vault)
    const denied = await buildDenyPaths(vault, 'chat')
    expect(denied.map(pair)).toEqual([
        {
            rel: '.daemon/memory/note.md',
            abs: join(root, '.daemon/memory/note.md'),
        },
    ])
})

// --- buildManagedSettingsDeny / absDenyPaths / denyPathSet ---
//
// buildManagedSettingsDeny's dual-form output is the fix for a real bug caught live: Claude
// Code's Read tool does not consistently resolve a relative `file_path` against an absolute
// deny pattern — a model asked to read "secret.md in the current directory" may call Read with
// file_path: "secret.md" (bare relative) just as often as the resolved absolute path. A rule
// keyed on only one form silently failed to match the other (see core/test/chat.test.ts's live
// "visibility" test and the git history for the empirical repro).

const SAMPLE_ENTRIES: DenyEntry[] = [
    { rel: 'secret.md', abs: '/vault/secret.md' },
    { rel: 'private/b.md', abs: '/vault/private/b.md' },
]

test('buildManagedSettingsDeny: emits Read/Edit/Write/NotebookEdit/Grep/Glob rules for BOTH the relative and absolute form of every entry', () => {
    const deny = buildManagedSettingsDeny(SAMPLE_ENTRIES)
    for (const tool of [
        'Read',
        'Edit',
        'Write',
        'NotebookEdit',
        'Grep',
        'Glob',
    ]) {
        expect(deny).toContain(`${tool}(secret.md)`)
        expect(deny).toContain(`${tool}(/vault/secret.md)`)
        expect(deny).toContain(`${tool}(private/b.md)`)
        expect(deny).toContain(`${tool}(/vault/private/b.md)`)
    }
    expect(deny.length).toBe(SAMPLE_ENTRIES.length * 6 * 2)
})

test('buildManagedSettingsDeny: denies the file-writing tools Write and NotebookEdit for a restricted path', () => {
    const deny = buildManagedSettingsDeny(SAMPLE_ENTRIES)
    expect(deny).toContain('Write(secret.md)')
    expect(deny).toContain('Write(/vault/secret.md)')
    expect(deny).toContain('NotebookEdit(secret.md)')
    expect(deny).toContain('NotebookEdit(/vault/secret.md)')
})

test('buildManagedSettingsDeny: a character a pattern reads otherwise matches any one character', () => {
    for (const [name, pattern] of [
        ['br [v2].md', 'br ?v2?.md'],
        ['star*.md', 'star?.md'],
        ['!top.md', '?top.md'],
        ['#hash.md', '?hash.md'],
        ['back\\slash.md', 'back?slash.md'],
        ['why?.md', 'why?.md'],
        ['par (1) {a,b}.md', 'par (1) {a,b}.md'],
    ]) {
        const deny = buildManagedSettingsDeny([{ rel: name!, abs: `/vault/${name}` }])
        expect(deny).toContain(`Read(${pattern})`)
        expect(deny).toContain(`Write(/vault/${pattern})`)
    }
})

test('buildManagedSettingsDeny: a name is denied in both Unicode forms', () => {
    for (const name of ['Caf\u00e9.md', 'Cafe\u0301.md']) {
        const deny = buildManagedSettingsDeny([{ rel: name, abs: `/vault/${name}` }])
        expect(deny).toContain('Read(Caf\u00e9.md)')
        expect(deny).toContain('Read(Cafe\u0301.md)')
    }
})

test('buildManagedSettingsDeny: empty entries → empty deny list', () => {
    expect(buildManagedSettingsDeny([])).toEqual([])
})

test('absDenyPaths: pulls just the absolute form, in order', () => {
    expect(absDenyPaths(SAMPLE_ENTRIES)).toEqual([
        '/vault/secret.md',
        '/vault/private/b.md',
    ])
})

test('denyPathSet: contains BOTH forms of every entry, for either-shape lookup', () => {
    const set = denyPathSet(SAMPLE_ENTRIES)
    expect(set.has('secret.md')).toBe(true)
    expect(set.has('/vault/secret.md')).toBe(true)
    expect(set.has('private/b.md')).toBe(true)
    expect(set.has('/vault/private/b.md')).toBe(true)
    expect(set.has('nope.md')).toBe(false)
    expect(set.size).toBe(4)
})

// sandbox.failIfUnavailable (2026-07-30 measurement, docs/vault/visibility.md +
// visibility-acceptance.md): a fixed `false` here let a session whose OS sandbox couldn't start
// run anyway with only managedSettings standing guard — which does nothing to a raw Bash `cat`/
// `bismuth read`/`python3 -c`. Both chat.ts and daemon/session.ts now compute this from the deny
// list instead of hardcoding it, so a restricted vault fails closed while an unrestricted one
// keeps working on a machine where the sandbox can't start at all.
test('sandboxFailIfUnavailable: true when the vault restricts something', () => {
    expect(sandboxFailIfUnavailable(SAMPLE_ENTRIES)).toBe(true)
    expect(sandboxFailIfUnavailable([SAMPLE_ENTRIES[0]])).toBe(true)
})

test('sandboxFailIfUnavailable: false when nothing is restricted — an unrestricted vault must not start failing chats just because sandboxing is unavailable on this machine', () => {
    expect(sandboxFailIfUnavailable([])).toBe(false)
})

// buildSandboxDenyPaths — the ONE list every agent spawn's read-deny is resolved from (chat.ts,
// the daemon's buildQueryOptions, the Seatbelt wrapper for non-Claude backends). It exists so the
// owner-token file cannot be covered on one path and missed on another; see its doc comment for
// why that file defeats every other layer at once.
describe('buildSandboxDenyPaths', () => {
    test('non-empty entries: restricted files + .git + the owner-token run records, all present', () => {
        const entries: DenyEntry[] = [
            { rel: 'secret.md', abs: '/vault/secret.md' },
        ]
        const out = buildSandboxDenyPaths(entries, '/vault')
        expect(out).toContain('/vault/secret.md')
        expect(out).toContain(join('/vault', '.git'))
        expect(out).toContain(ownerTokenDenyPath())
    })

    test('empty entries -> empty result: an unrestricted vault spawns with no sandbox at all, so there is no profile for a token deny to ride in on and nothing for it to protect', () => {
        expect(buildSandboxDenyPaths([], '/vault')).toEqual([])
    })

    test('the folder of the run records is held, so every vault is, with or without a record yet', () => {
        const out = buildSandboxDenyPaths(
            [{ rel: 's.md', abs: '/vault/s.md' }],
            '/vault',
        )
        for (const v of ['/vault', '/another']) expect(out).toContain(dirname(runRecordPath(v)))
    })
})

// The history of a hidden note is where git keeps it, which is not always `<vault>/.git`.
describe('sandboxDenyRead: git history above the vault', () => {
    const note = (vault: string): DenyEntry[] => [{ rel: 'P/s.md', abs: join(vault, 'P/s.md') }]
    const dir = (...parts: string[]) => {
        const p = join(...parts)
        mkdirSync(p, { recursive: true })
        return p
    }

    test('a vault inside a bigger repository holds that repository\'s .git, and the vault\'s own even when absent', () => {
        const repo = realpathSync(tempDir('git-above-'))
        dir(repo, '.git')
        const vault = dir(repo, 'notes')
        const out = sandboxDenyRead(note(vault), vault)
        expect(out).toContain(join(repo, '.git'))
        expect(out).toContain(join(vault, '.git'))
    })

    test('a folder above the vault that is not a repository adds nothing', () => {
        const root = realpathSync(tempDir('git-none-'))
        const vault = dir(root, 'a', 'notes')
        const gits = sandboxDenyRead(note(vault), vault).filter(p => p.endsWith('/.git'))
        expect(gits).not.toContain(join(root, '.git'))
        expect(gits).not.toContain(join(root, 'a', '.git'))
        expect(gits).toContain(join(vault, '.git'))
    })

    test('a .git file is followed to its folder and to the shared one (relative and absolute)', () => {
        const base = realpathSync(tempDir('git-worktree-'))
        const main = dir(base, 'main')
        const shared = dir(main, '.git')
        const wt = dir(shared, 'worktrees', 'w1')
        writeFileSync(join(wt, 'commondir'), '../..\n')
        const vault = dir(base, 'wt')
        writeFileSync(join(vault, '.git'), `gitdir: ${wt}\n`)
        const out = sandboxDenyRead(note(vault), vault)
        expect(out).toEqual(expect.arrayContaining([join(vault, '.git'), wt, shared]))

        // The same with a relative gitdir.
        const vault2 = dir(base, 'wt2')
        writeFileSync(join(vault2, '.git'), 'gitdir: ../main/.git/worktrees/w1\n')
        expect(sandboxDenyRead(note(vault2), vault2)).toEqual(expect.arrayContaining([wt, shared]))
    })

    test('a submodule holds its modules folder and the parent repository above it', () => {
        const base = realpathSync(tempDir('git-sub-'))
        const parent = dir(base, 'super')
        const modules = dir(parent, '.git', 'modules', 'notes')
        const vault = dir(parent, 'notes')
        writeFileSync(join(vault, '.git'), 'gitdir: ../.git/modules/notes\n')
        const out = sandboxDenyRead(note(vault), vault)
        expect(out).toEqual(expect.arrayContaining([modules, join(parent, '.git')]))
    })

    test('a path reached through a symlink is held in both spellings', () => {
        const base = realpathSync(tempDir('git-link-'))
        const repo = dir(base, 'real')
        dir(repo, '.git')
        const vault = dir(repo, 'notes')
        symlinkSync(repo, join(base, 'link'))
        const out = sandboxDenyRead(note(join(base, 'link', 'notes')), join(base, 'link', 'notes'))
        expect(out).toEqual(expect.arrayContaining([join(repo, '.git'), join(base, 'link', '.git')]))
        expect(out).toContain(join(vault, '.git'))
    })

    test('never throws: a garbled, huge or dangling .git file is held as it is', () => {
        const base = realpathSync(tempDir('git-bad-'))
        const a = dir(base, 'a')
        writeFileSync(join(a, '.git'), 'not a pointer')
        const b = dir(base, 'b')
        writeFileSync(join(b, '.git'), `gitdir: ${'x'.repeat(10_000)}`)
        const c = dir(base, 'c')
        writeFileSync(join(c, '.git'), 'gitdir: /no/such/place\n')
        for (const v of [a, b, c]) {
            expect(sandboxDenyRead(note(v), v)).toContain(join(v, '.git'))
        }
        expect(gitHistoryPaths(join(base, 'missing', 'vault'))).toContain(join(base, 'missing', 'vault', '.git'))
    })

    test('a repository nested in the vault is held when it holds a hidden file, and one that holds none is not', () => {
        const vault = realpathSync(tempDir('git-nested-'))
        const secret = dir(vault, 'Proj')
        dir(secret, '.git')
        dir(vault, 'Proj', 'deep', 'er')
        dir(vault, 'Clean', '.git')
        const entries: DenyEntry[] = [
            { rel: 'Proj/deep/er/s.md', abs: join(vault, 'Proj/deep/er/s.md') },
            { rel: 'top.md', abs: join(vault, 'top.md') },
        ]
        const out = sandboxDenyRead(entries, vault)
        expect(out).toContain(join(vault, 'Proj', '.git'))
        expect(out).not.toContain(join(vault, 'Clean', '.git'))
    })

    test('a hidden file reached through a symlinked folder holds the repository in both spellings', () => {
        const base = realpathSync(tempDir('git-nested-link-'))
        const vault = dir(base, 'v')
        const real = dir(base, 'elsewhere')
        dir(real, '.git')
        symlinkSync(real, join(vault, 'Proj'))
        const entries: DenyEntry[] = [
            { rel: 'Proj/s.md', abs: join(real, 's.md'), aliases: [join(vault, 'Proj/s.md')] },
        ]
        expect(sandboxDenyRead(entries, vault)).toContain(join(real, '.git'))
    })

    /** An object store with one pack in it, in a folder no name gives away. */
    const packed = (...parts: string[]) => {
        const store = join(...parts)
        dir(store, 'info')
        writeFileSync(join(dir(store, 'pack'), 'pack-1.pack'), 'PACK')
        return store
    }
    const borrow = (store: string, ...from: string[]) =>
        writeFileSync(join(dir(store, 'info'), 'alternates'), `${from.join('\n')}\n`)
    /** A git folder in a folder no name gives away. */
    const gitDir = (...parts: string[]) => {
        const g = dir(...parts)
        writeFileSync(join(g, 'HEAD'), 'ref: refs/heads/main\n')
        packed(g, 'objects')
        dir(g, 'refs')
        return g
    }

    test('a repository that borrows objects holds every store it borrows from, however long the list', () => {
        const base = realpathSync(tempDir('git-alt-'))
        const stores = Array.from({ length: 20 }, (_, i) => packed(base, `s${i}`))
        const quoted = packed(base, 'caf\u00e9 "q"')
        const vault = dir(base, 'v')
        const own = dir(vault, '.git', 'objects')
        borrow(own, '# a note', '/no/such/store', base, ...stores.slice(0, 19), `../../../s19`, `"${base}/caf\\303\\251 \\"q\\""`)
        const out = sandboxDenyRead(note(vault), vault)
        expect(out).toEqual(expect.arrayContaining([...stores, quoted]))
        expect(out).not.toContain('/no/such/store')
        expect(out).not.toContain(base)
    })

    test('borrowed stores are followed as far as git follows them, and a loop ends', () => {
        const base = realpathSync(tempDir('git-chain-'))
        const stores = Array.from({ length: 8 }, (_, i) => packed(base, `s${i}`))
        stores.slice(1).forEach((s, i) => borrow(stores[i]!, s))
        const vault = dir(base, 'v')
        borrow(dir(vault, '.git', 'objects'), stores[0]!)
        const out = sandboxDenyRead(note(vault), vault)
        // The repository's own list is the first of the six that git reads.
        expect(out.filter(p => stores.includes(p))).toEqual(stores.slice(0, 6))
        borrow(stores[2]!, stores[0]!, join(vault, '.git', 'objects'))
        expect(sandboxDenyRead(note(vault), vault)).toEqual(expect.arrayContaining(stores.slice(0, 3)))
    })

    test('a pointer to anything but a git folder adds nothing', () => {
        const base = realpathSync(tempDir('git-odd-'))
        const vault = dir(base, 'v')
        dir(vault, 'P')
        dir(vault, 'Notes')
        writeFileSync(join(vault, 'a.md'), 'x')
        symlinkSync(vault, join(base, 'again'))
        const plain = sandboxDenyRead(note(vault), vault)
        const odd = ['..', '../', '.', '/', base, vault, join(base, 'again'), '../Notes', '../a.md', '/usr', '/bin', '/usr/bin', '/bin/sh', '/dev', homedir()]
        for (const target of odd)
            for (const commondir of [false, true]) {
                const g = gitDir(base, 'g', String(commondir))
                if (commondir) writeFileSync(join(g, 'commondir'), target)
                writeFileSync(join(vault, 'P', '.git'), `gitdir: ${commondir ? g : target}\n`)
                const added = sandboxDenyRead(note(vault), vault).filter(p => !plain.includes(p))
                expect(added, `${target} ${commondir}`).toEqual([join(vault, 'P', '.git'), ...(commondir ? [g] : [])])
            }
        for (const target of odd.slice(0, 7)) {
            rmSync(join(vault, 'P', '.git'))
            symlinkSync(target, join(vault, 'P', '.git'))
            expect(sandboxDenyRead(note(vault), vault), target).toEqual(plain)
        }
    })

    test('a git folder that the vault is, or is inside, keeps its history held and the vault readable', () => {
        const base = realpathSync(tempDir('git-around-'))
        const outer = gitDir(base, 'outer')
        const vault = gitDir(outer, 'v')
        dir(vault, 'logs')
        writeFileSync(join(dir(vault, 'P'), '.git'), 'gitdir: ..\n')
        writeFileSync(join(vault, 'commondir'), outer)
        const out = sandboxDenyRead(note(vault), vault)
        expect(out).toEqual(expect.arrayContaining([join(vault, 'objects'), join(outer, 'objects')]))
        // `logs` is a folder of notes here, not git's.
        for (const p of [vault, outer, base, '/', join(vault, 'logs')]) expect(out).not.toContain(p)
    })

    test('a git folder with other things beside it has its history held and the rest left alone', () => {
        const base = realpathSync(tempDir('git-mixed-'))
        const vault = dir(base, 'v')
        const mixed = gitDir(vault, 'Notes')
        writeFileSync(join(mixed, 'a.md'), 'x')
        writeFileSync(join(dir(vault, 'P'), '.git'), 'gitdir: ../Notes\n')
        const out = sandboxDenyRead(note(vault), vault)
        expect(out).toContain(join(mixed, 'objects'))
        expect(out).not.toContain(mixed)
    })

    test('every pointer git accepts is followed to the folder it opens', () => {
        const base = realpathSync(tempDir('git-forms-'))
        const store = gitDir(base, 'elsewhere', 'store')
        const vault = dir(base, 'v')
        const dot = join(dir(vault, 'P'), '.git')
        dir(base, 'elsewhere', 'in')
        symlinkSync(join(base, 'elsewhere', 'in'), join(vault, 'P', 'ln'))
        for (const text of [`gitdir: ${store}`, `gitdir: ${store}${'\n'.repeat(10_000)}`, `gitdir: ${store}\r\n`, 'gitdir: ln/../store\n']) {
            writeFileSync(dot, text)
            expect(sandboxDenyRead(note(vault), vault), text.slice(0, 99)).toContain(store)
        }
        const spaced = gitDir(base, 'ends in a space ')
        writeFileSync(dot, `gitdir: ${spaced}\n`)
        expect(sandboxDenyRead(note(vault), vault)).toContain(spaced)
        // A link to a pointer file, and one to a worktree's folder.
        const shared = gitDir(base, 'shared')
        const wt = gitDir(base, 'wt')
        writeFileSync(join(wt, 'commondir'), '../shared\n')
        writeFileSync(join(base, 'pointer'), `gitdir: ${wt}\n`)
        for (const to of [wt, join(base, 'pointer')]) {
            rmSync(dot)
            symlinkSync(to, dot)
            expect(sandboxDenyRead(note(vault), vault), to).toEqual(expect.arrayContaining([wt, shared]))
        }
    })

    test('objects kept behind a link are held where they are', () => {
        const base = realpathSync(tempDir('git-objlink-'))
        const store = packed(base, 'kept')
        const vault = dir(base, 'v')
        symlinkSync(store, join(dir(vault, '.git'), 'objects'))
        expect(sandboxDenyRead(note(vault), vault)).toContain(store)
        rmSync(join(vault, '.git', 'objects'))
        dir(vault, '.git', 'objects')
        symlinkSync(join(store, 'pack'), join(vault, '.git', 'objects', 'pack'))
        expect(sandboxDenyRead(note(vault), vault)).toContain(join(store, 'pack'))
    })

    test('a pipe in place of a file git reads does not stop the walk', () => {
        const base = realpathSync(tempDir('git-pipe-'))
        const vault = dir(base, 'v')
        const g = gitDir(base, 'g')
        writeFileSync(join(vault, '.git'), `gitdir: ${g}\n`)
        for (const p of [join(g, 'commondir'), join(g, 'objects', 'info', 'alternates')]) Bun.spawnSync(['mkfifo', p])
        expect(sandboxDenyRead(note(vault), vault)).toContain(g)
    })

    test('2000 hidden files in many folders cost a bounded number of stats', () => {
        const vault = realpathSync(tempDir('git-many-'))
        const entries: DenyEntry[] = []
        for (let i = 0; i < 2000; i++) {
            const rel = `d${i % 400}/e${i % 37}/f${i}.md`
            entries.push({ rel, abs: join(vault, rel) })
        }
        const t = performance.now()
        sandboxDenyRead(entries, vault)
        expect(performance.now() - t).toBeLessThan(2000)
    })

    test('a vault that hides only chats holds no git folder', () => {
        const repo = realpathSync(tempDir('git-chat-'))
        dir(repo, '.git')
        const vault = dir(repo, 'notes')
        const chat: DenyEntry[] = [{ rel: '/x/c.jsonl', abs: '/x/c.jsonl', kind: 'chat' }]
        expect(sandboxDenyRead(chat, vault)).toEqual(['/x/c.jsonl'])
    })
})

// --- review-fix regressions: non-md files, trailing-slash keys, memory-note cascade ---

test('buildDenyPaths: a folder rule covers NON-markdown files too (badge vs deny must agree)', async () => {
    const vault = makeVault({
        'private/notes.md': '# Notes\n',
        'private/data.yaml': 'key: value\n',
        'private/scan.png': '\x89PNG binary-ish',
        'public.md': '# Public\n',
    })
    await setFolderVisibility(vault, 'private', 'hidden')
    const root = await realVault(vault)
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    // The .yaml and .png in the hidden folder are denied, not just the .md — matching the tree badge.
    expect(denied).toEqual([
        'private/data.yaml',
        'private/notes.md',
        'private/scan.png',
    ])
    // sanity: absolute forms are canonical
    expect(
        (await buildDenyPaths(vault, 'chat')).every(e =>
            e.abs.startsWith(root),
        ),
    ).toBe(true)
})

test("buildDenyPaths: a .draw.png / .draw.pdf export sidecar of a hidden drawing IS denied (regression: it used to be explicitly excluded as an 'export artifact')", async () => {
    const vault = makeVault({
        'private/sketch.draw.png': 'binary',
        'private/real.md': '# Real\n',
    })
    await setFolderVisibility(vault, 'private', 'hidden')
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual(['private/real.md', 'private/sketch.draw.png'])
})

test('setFolderVisibility + resolveVisibility: a trailing-slash folder key still enforces', async () => {
    const vault = makeVault({ 'Private/secret.md': '# S\n' })
    const persisted = await setFolderVisibility(vault, 'Private/', 'hidden') // trailing slash (CLI/tab-complete)
    expect(persisted).toBe(true)
    const res = await readFolderVisibilityResult(vault)
    if (!res.ok) throw new Error(res.reason)
    const map = res.map
    expect(resolveVisibility('Private/secret.md', undefined, map)).toBe(
        'hidden',
    )
    // and the deny list actually restricts it
    expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel)).toContain(
        'Private/secret.md',
    )
})

test('buildDenyPaths: a memory note under .daemon/memory is gated by its OWN frontmatter, never folder cascade', async () => {
    const vault = makeVault({
        '.daemon/memory/fact.md': '# a plain memory note\n',
        '.daemon/memory/hushed.md':
            '---\nvisibility: hidden\n---\n# secret memory\n',
    })
    // A folder rule on .daemon/memory must NOT cascade (recall doesn't know the folder map — see F).
    await setFolderVisibility(vault, '.daemon/memory', 'hidden')
    const denied = (await buildDenyPaths(vault, 'daemon'))
        .map(e => e.rel)
        .sort()
    // Only the note with explicit frontmatter is denied; the cascade is ignored under .daemon/memory.
    expect(denied).toEqual(['.daemon/memory/hushed.md'])
})

// --- isDeniedPath: the matcher every gate that inspects a MODEL-supplied path must use ----------
// A raw `denyPathSet(...).has(p)` is an exact byte comparison. Red-teaming the shipped chat.ts check
// found that a differently-cased path walks straight through it on macOS, where the filesystem is
// case-insensitive so both spellings open the same file.

const ENTRIES = [{ rel: 'Private/secret.md', abs: '/v/Private/secret.md' }]

test('isDeniedPath matches the exact relative and absolute forms', () => {
    expect(isDeniedPath(ENTRIES, 'Private/secret.md')).toBe(true)
    expect(isDeniedPath(ENTRIES, '/v/Private/secret.md')).toBe(true)
})

test('isDeniedPath matches a DIFFERENTLY-CASED path — the verified bypass', () => {
    expect(isDeniedPath(ENTRIES, 'private/SECRET.md')).toBe(true)
    expect(isDeniedPath(ENTRIES, '/V/PRIVATE/Secret.MD')).toBe(true)
})

test('isDeniedPath tolerates the shapes a model actually emits', () => {
    expect(isDeniedPath(ENTRIES, './Private/secret.md')).toBe(true)
    expect(isDeniedPath(ENTRIES, 'Private//secret.md')).toBe(true)
})

test('isDeniedPath matches a path UNDER a restricted directory entry', () => {
    const dirs = [{ rel: 'Private', abs: '/v/Private' }]
    expect(isDeniedPath(dirs, 'Private/deep/nested.md')).toBe(true)
    expect(isDeniedPath(dirs, '/v/Private/deep/nested.md')).toBe(true)
})

test('isDeniedPath does not match an unrelated path, or a mere prefix collision', () => {
    expect(isDeniedPath(ENTRIES, 'Public/secret.md')).toBe(false)
    expect(isDeniedPath(ENTRIES, 'open.md')).toBe(false)
    // "Private2" must NOT match a "Private" entry — the subpath check needs the separator.
    expect(
        isDeniedPath([{ rel: 'Private', abs: '/v/Private' }], 'Private2/x.md'),
    ).toBe(false)
})

test('isDeniedPath is safe on empty input', () => {
    expect(isDeniedPath([], 'anything.md')).toBe(false)
    expect(isDeniedPath(ENTRIES, '')).toBe(false)
})

// --- discovery-walk fixes: extension allowlist, dot-directories, frontmatter on any extension,
// export-sidecar stem inheritance, 512-byte head escalation. Each of these fails against the OLD
// implementation (isTreeSurfacedFile's extension allowlist + isMd-gated frontmatter reads).

test('buildDenyPaths: EVERY extension inside a hidden folder is denied, not just the recognized note types (T-D1)', async () => {
    const vault = makeVault({
        'priv/note.md': '# Note\n',
        'priv/notes.txt': 'some plain text, no frontmatter\n',
        'priv/data.json': '{"k":"v"}\n',
        'priv/sketch.draw': 'drawing json blob\n',
        'priv/sketch.draw.png': 'binary\n',
        'public.md': '# Public\n',
    })
    await setFolderVisibility(vault, 'priv', 'hidden')
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual([
        'priv/data.json',
        'priv/note.md',
        'priv/notes.txt',
        'priv/sketch.draw',
        'priv/sketch.draw.png',
    ])
})

test('buildDenyPaths: an explicit visibility: all override inside the same hidden folder still exempts that one file', async () => {
    const vault = makeVault({
        'priv/note.md': '# Note\n',
        'priv/notes.txt': 'plain text\n',
        'priv/exposed.md': '---\nvisibility: all\n---\n# Exposed\n',
    })
    await setFolderVisibility(vault, 'priv', 'hidden')
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual(['priv/note.md', 'priv/notes.txt'])
})

test('buildDenyPaths: a note stashed in a DOT-DIRECTORY is still walked and denied (dot-dirs are no longer skipped wholesale)', async () => {
    const vault = makeVault({
        '.stash/inside.md': '---\nvisibility: hidden\n---\n# Stashed\n',
        'public.md': '# Public\n',
    })
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual(['.stash/inside.md'])
})

test('buildDenyPaths: .git and .settings are still excluded from the walk (not treated as vault content)', async () => {
    const vault = makeVault({
        '.git/HEAD': 'ref: refs/heads/main\n',
        '.settings': 'folderVisibility: {}\n',
        'public.md': '# Public\n',
    })
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual([])
})

test("buildDenyPaths: a hidden note's frontmatter is honored on a NON-.md extension too (copy/rename/hard-link carry the same bytes)", async () => {
    const secretBody = '---\nvisibility: hidden\n---\n# Secret\nTOKEN-9001\n'
    const vault = makeVault({
        'secret.md': secretBody,
        // Same frontmatter bytes, untracked extensions, no folder rule involved at all — the OLD
        // isMd-gated read never opened these, so they leaked regardless of extension widening.
        'secret-copy.txt': secretBody,
        'secret.json': secretBody,
    })
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual(['secret-copy.txt', 'secret.json', 'secret.md'])
})

test('buildDenyPaths: a hard-linked copy of a hidden note is denied too (same inode, different name/extension)', async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
    })
    const { linkSync } = await import('node:fs')
    linkSync(join(vault, 'secret.md'), join(vault, 'secret-hard.txt'))
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual(['secret-hard.txt', 'secret.md'])
})

test('buildDenyPaths: frontmatter whose closing fence lies PAST the 512-byte head is still parsed (head-read escalates to a bigger read)', async () => {
    // Pad the frontmatter well past 512 bytes with an inert filler key before the real value, so
    // the closing `---` cannot possibly be within the first read.
    const filler =
        'notes: |\n' +
        Array.from(
            { length: 40 },
            (_, i) => `  line ${i} filler filler filler filler`,
        ).join('\n') +
        '\n'
    const body = `---\n${filler}visibility: hidden\n---\n# Big frontmatter\n`
    expect(body.indexOf('---', 4)).toBeGreaterThan(512) // sanity: the fixture actually exercises escalation
    const vault = makeVault({ 'big.md': body })
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel)
    expect(denied).toEqual(['big.md'])
})

test('buildDenyPaths: frontmatter whose closing fence lies past the 64 KiB ceiling fails CLOSED (hidden), never open', async () => {
    const filler = 'notes: |\n' + 'x'.repeat(70 * 1024) + '\n'
    const body = `---\n${filler}visibility: hidden\n---\n# Huge frontmatter\n`
    const vault = makeVault({ 'huge.md': body })
    // An uncapped parser would see `visibility: hidden`; the bounded walk cannot, so it denies.
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel)
    expect(denied).toEqual(['huge.md'])
})

test("stem inheritance (T-D2): a hidden drawing's export sidecars inherit its restriction even with NO folder rule involved", async () => {
    const vault = makeVault({
        'diagram.md': '---\nvisibility: hidden\n---\n# Diagram\n',
        'diagram.draw': 'drawing json blob\n',
        'diagram.draw.png': 'binary\n',
        'diagram.draw.pdf': 'binary\n',
        'other.png': 'unrelated sibling, different stem\n',
    })
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual([
        'diagram.draw',
        'diagram.draw.pdf',
        'diagram.draw.png',
        'diagram.md',
    ])
})

test('stem inheritance (T-D2b): an explicit visibility: all file still wins for itself even beside a hidden same-stem sibling', async () => {
    const vault = makeVault({
        'note.draw': 'drawing json blob\n',
        // Folder-cascade-free: note.draw becomes restricted only via a THIRD stem-mate that's
        // explicitly hidden, so note.md's own "all" override must still win for itself.
        'note.hidden-marker.md': '---\nvisibility: hidden\n---\n# Marker\n',
        'note.md': '---\nvisibility: all\n---\n# Note\n',
    })
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    // "note.hidden-marker.md" stems to "note" (pre-first-dot), same as "note.draw" and "note.md".
    expect(denied).toEqual(['note.draw', 'note.hidden-marker.md'])
    expect(denied).not.toContain('note.md')
})

test('verification scenario from the task: a.md/b.txt/c.json/sketch.draw+.png in a hidden folder are ALL denied, and an explicit override survives', async () => {
    const vault = makeVault({
        'hidden-folder/a.md': '# A\n',
        'hidden-folder/b.txt': 'plain text\n',
        'hidden-folder/c.json': '{"a":1}\n',
        'hidden-folder/sketch.draw': 'drawing blob\n',
        'hidden-folder/sketch.draw.png': 'binary\n',
        'hidden-folder/exempt.md': '---\nvisibility: all\n---\n# Exempt\n',
    })
    await setFolderVisibility(vault, 'hidden-folder', 'hidden')
    const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
    expect(denied).toEqual([
        'hidden-folder/a.md',
        'hidden-folder/b.txt',
        'hidden-folder/c.json',
        'hidden-folder/sketch.draw',
        'hidden-folder/sketch.draw.png',
    ])
    expect(denied).not.toContain('hidden-folder/exempt.md')
})

// --- Path spelling: `.`/`..` segments, unicode form, and the vault-escaping relative form ---
//
// Each spelling below names the SAME file as the plain one: `resolveInVault` (core/src/files.ts)
// resolves the path before its containment check, so `readNote` opens the hidden note under every
// one of them. Asserting on readNote alongside isDeniedPath is what keeps these from being
// self-referential — the property is "the deny check agrees with what the filesystem will open",
// not "the deny check agrees with a list this test wrote down".

test('isDeniedPath: a `.` or `..` segment names the same file, and readNote opens it under both', async () => {
    const vault = makeVault({
        'Private/secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
    })
    const entries = await buildDenyPaths(vault, 'daemon')
    for (const spelling of [
        'Private/secret.md',
        'Private/./secret.md',
        'Private/../Private/secret.md',
        './Private/../Private/./secret.md',
    ]) {
        // The filesystem opens it...
        expect(await readNote(vault, spelling)).toContain('# Secret')
        // ...so the deny check must say so too.
        expect(isDeniedPath(entries, spelling)).toBe(true)
    }
})

test('isDeniedPath: a relative path that climbs out of the vault and back in is denied', async () => {
    const vault = makeVault({
        'Private/secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
    })
    const entries = await buildDenyPaths(vault, 'daemon')
    const escaping = `../${basename(vault)}/Private/secret.md`
    expect(await readNote(vault, escaping)).toContain('# Secret')
    expect(isDeniedPath(entries, escaping)).toBe(true)
})

test('isDeniedPath: a `..` that does NOT resolve back to a restricted file stays allowed', async () => {
    const vault = makeVault({
        'Private/secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
        'public.md': '# Public\n',
    })
    const entries = await buildDenyPaths(vault, 'daemon')
    // Climbs out of Private/ and lands on a visible note — the segment resolution must not smear
    // the deny across everything containing the word "Private".
    expect(isDeniedPath(entries, 'Private/../public.md')).toBe(false)
    expect(isDeniedPath(entries, 'public.md')).toBe(false)
})

test('isDeniedPath: an NFC spelling of an NFD filename is denied (both open the same file)', async () => {
    const nfd = 'Private/cafe\u0301.md' // e + combining acute
    const nfc = 'Private/caf\u00e9.md' // precomposed e-acute
    expect(nfd).not.toBe(nfc)
    const vault = makeVault({ [nfd]: '---\nvisibility: hidden\n---\n# Cafe\n' })
    const entries = await buildDenyPaths(vault, 'daemon')
    for (const spelling of [nfd, nfc]) {
        expect(await readNote(vault, spelling)).toContain('# Cafe')
        expect(isDeniedPath(entries, spelling)).toBe(true)
    }
})

// --- Symlinked directories ---

test('buildDenyPaths: a symlinked directory is walked, so the subtree behind it is denied', async () => {
    const vault = makeVault({
        'real-hidden/inside.md': '---\nvisibility: hidden\n---\n# Inside\n',
        'public.md': '# Public\n',
    })
    symlinkSync(join(vault, 'real-hidden'), join(vault, 'link-to-hidden'))
    const entries = await buildDenyPaths(vault, 'daemon')
    // Readable through the link...
    expect(await readNote(vault, 'link-to-hidden/inside.md')).toContain(
        '# Inside',
    )
    // ...so it must be denied under the link's spelling as well as the real one.
    expect(isDeniedPath(entries, 'link-to-hidden/inside.md')).toBe(true)
    expect(isDeniedPath(entries, 'real-hidden/inside.md')).toBe(true)
    expect(isDeniedPath(entries, 'public.md')).toBe(false)
})

test('buildDenyPaths: a file under a symlinked directory denies BOTH absolute spellings, as one entry', async () => {
    const vault = makeVault({
        'realdir/secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
    })
    symlinkSync(join(vault, 'realdir'), join(vault, 'linkdir'))
    const canonical = await realpath(vault)
    const entries = await buildDenyPaths(vault, 'daemon')
    const linked = entries.find(e => e.rel === 'linkdir/secret.md')
    expect(linked).toBeDefined()
    // One ENTRY per file (so a "N notes are restricted" message counts notes)...
    expect(entries.filter(e => e.rel === 'linkdir/secret.md')).toHaveLength(1)
    // ...carrying every absolute path the file is readable at, and NOTHING else. Two independent
    // aliasing axes multiply here: the link vs. the real directory, and (on a macOS tmpdir) the
    // caller's `/var/…` root spelling vs. its `/private/var/…` canonical form. Asserted
    // exhaustively rather than by containment, so a spurious extra path fails the test too — this
    // is the list that becomes the sandbox deny-read, and its size is part of what it claims.
    // `realdir/secret.md` appears twice: once as its own entry's `abs`, once as the linked entry's
    // resolved alias. Duplicates are harmless downstream (deny lists are sets in effect) and are
    // pinned here rather than papered over, so a change in de-duplication is visible.
    expect(absDenyPaths(entries).sort()).toEqual(
        [
            join(canonical, 'linkdir/secret.md'),
            join(canonical, 'realdir/secret.md'),
            join(canonical, 'realdir/secret.md'),
            join(vault, 'linkdir/secret.md'),
            join(vault, 'realdir/secret.md'),
        ].sort(),
    )
    // The sandbox deny-read list must carry the resolved spelling too — a tool that resolves the
    // link reports that one, and a deny keyed only on the link path would never match it.
    expect(sandboxDenyRead(entries, vault)).toContain(
        join(canonical, 'realdir/secret.md'),
    )
    expect(sandboxDenyRead(entries, vault)).toContain(
        join(canonical, 'linkdir/secret.md'),
    )
})

test('buildDenyPaths: a symlink cycle terminates instead of recursing forever', async () => {
    const vault = makeVault({
        'a/secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
    })
    // a/loop -> a  (a link back onto its own ancestor chain)
    symlinkSync(join(vault, 'a'), join(vault, 'a', 'loop'))
    const entries = await buildDenyPaths(vault, 'daemon')
    expect(entries.map(e => e.rel)).toContain('a/secret.md')
    // Followed once through the link, then stopped — never "a/loop/loop/...".
    expect(entries.every(e => !e.rel.includes('loop/loop'))).toBe(true)
})

test('buildDenyPaths: a symlink to a FILE is still enforced, and a broken link is harmless', async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
    })
    symlinkSync(join(vault, 'secret.md'), join(vault, 'alias.md'))
    symlinkSync(join(vault, 'nowhere.md'), join(vault, 'broken.md'))
    const entries = await buildDenyPaths(vault, 'daemon')
    // alias.md carries the same frontmatter bytes, read through the link.
    expect(entries.map(e => e.rel).sort()).toEqual(['alias.md', 'secret.md'])
})

test('buildDenyPaths: a link takes the level of the file it leads to, by folder rule', async () => {
    const vault = makeVault({
        'Private/secret.md': '# Secret\n',
        'Private/deep/more.md': '# More\n',
        'Journal/day.md': '# Day\n',
        'Public/open.md': '# Open\n',
        '.settings': 'folderVisibility:\n  Private: hidden\n  Journal: chat-only\n',
    })
    symlinkSync('../Private/secret.md', join(vault, 'Public', 'file.md'))
    symlinkSync('file.md', join(vault, 'Public', 'chain.md'))
    symlinkSync('../Private/deep', join(vault, 'Public', 'folder'))
    symlinkSync('../Journal/day.md', join(vault, 'Public', 'day.md'))
    // Inside the hidden folder, pointing out at a visible note: the link is hidden, the note is not.
    symlinkSync('../Public/open.md', join(vault, 'Private', 'out.md'))
    for (const channel of ['chat', 'daemon'] as const) {
        const entries = await buildDenyPaths(vault, channel)
        for (const p of ['Public/file.md', 'Public/chain.md', 'Public/folder/more.md', 'Private/out.md'])
            expect([channel, p, isDeniedPath(entries, p)]).toEqual([channel, p, true])
        expect(isDeniedPath(entries, 'Public/open.md')).toBe(false)
        expect(isDeniedPath(entries, 'Public/day.md')).toBe(channel === 'daemon')
    }
})

test('readDeniedIn: a link made after the rules were read is hidden by the file it opens', async () => {
    const vault = makeVault({ 'Private/secret.md': 'x', 'Public/open.md': 'x', '.settings': 'folderVisibility:\n  Private: hidden\n' })
    const entries = await buildDenyPaths(vault, 'chat')
    symlinkSync('../Private/secret.md', join(vault, 'Public', 'late.md'))
    symlinkSync('../Private', join(vault, 'Public', 'late'))
    for (const p of ['Public/late.md', 'Public/late/secret.md']) expect(readDeniedIn(vault, entries, p)).toBe(true)
    for (const p of ['Public/open.md', 'Public/missing.md']) expect(readDeniedIn(vault, entries, p)).toBe(false)
})

// --- Undetermined: the walk could not enumerate what is restricted ---

test('resolveDenyPlan: a vault that is not there is undetermined, NOT unrestricted', async () => {
    const missing = join(tmpdir(), `bismuth-absent-${Date.now()}`)
    const plan = await resolveDenyPlan(missing, 'daemon')
    expect(plan.determined).toBe(false)
    // The whole point of the distinction: `[]` would have read as "nothing is hidden".
    expect(plan).not.toMatchObject({ determined: true, entries: [] })
})

test('buildDenyPaths: a vault that is not there throws rather than returning an empty list', async () => {
    const missing = join(tmpdir(), `bismuth-absent-${Date.now()}`)
    expect(buildDenyPaths(missing, 'daemon')).rejects.toThrow(
        VisibilityUndeterminedError,
    )
})

test('resolveDenyPlan: an unreadable SUBDIRECTORY is undetermined (it may hold restricted notes)', async () => {
    const vault = makeVault({
        'public.md': '# Public\n',
        'locked/inside.md': '# Inside\n',
    })
    const locked = join(vault, 'locked')
    chmodSync(locked, 0o000)
    try {
        const plan = await resolveDenyPlan(vault, 'daemon')
        expect(plan.determined).toBe(false)
    } finally {
        chmodSync(locked, 0o755)
    }
})

test('resolveDenyPlan: a corrupt .settings is undetermined, and the folder cascade does not silently vanish', async () => {
    const vault = makeVault({
        'Private/secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
        'real-hidden/inside.md': '# Inside\n',
    })
    await setFolderVisibility(vault, 'real-hidden', 'hidden')
    const before = await resolveDenyPlan(vault, 'daemon')
    expect(before.determined).toBe(true)
    expect(before.determined && before.entries.map(e => e.rel).sort()).toEqual([
        'Private/secret.md',
        'real-hidden/inside.md',
    ])

    // One stray fragment appended to the same file the cascade was read from.
    appendFileSync(join(vault, '.settings'), '\n  [not: valid yaml\n:::\n')

    const after = await resolveDenyPlan(vault, 'daemon')
    expect(after.determined).toBe(false)
    // Specifically NOT the pre-fix behaviour: the folder-hidden note quietly dropping off the list
    // while the frontmatter-hidden one stayed, with no error anywhere.
    expect(after).not.toMatchObject({ determined: true })
})

test('resolveDenyPlan: an ABSENT .settings is determined — a vault that hides nothing is an answer', async () => {
    const vault = makeVault({ 'public.md': '# Public\n' })
    const plan = await resolveDenyPlan(vault, 'daemon')
    expect(plan).toEqual({ determined: true, entries: [] })
})

test('the fail-safes downstream of an undetermined walk cannot be reached with an empty list', async () => {
    const missing = join(tmpdir(), `bismuth-absent-${Date.now()}`)
    // resolveVisibilityGate's "an UNREADABLE vault refuses" branch — unreachable before, because the
    // walk answered [] and the gate short-circuited on "restricts nothing, allow everything".
    const verdict = await resolveVisibilityGate('opencode', 'daemon', missing)
    expect(verdict.allowed).toBe(false)
    // The CLI gate's refusal, same story: `search` is a content-scanning command.
    const decision = await gateCliArgs(['search', 'secret'], {
        BISMUTH_VAULT: missing,
        BISMUTH_MCP_CHANNEL: 'daemon',
    })
    expect(decision.allowed).toBe(false)
})

// --- The caller's own root spelling (macOS firmlinks) ---

test("buildDenyPaths: the caller's own root spelling is an alias when it differs from the canonical one", async () => {
    // A macOS tmpdir IS this case: mkdtemp hands back /var/folders/… which realpaths to
    // /private/var/folders/… through a firmlink, and BOTH open the file. A session started with
    // cwd=/var/… reports that spelling, so a deny list holding only the canonical one matched nothing.
    const vault = makeVault({
        'Private/secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
    })
    const canonical = await realpath(vault)
    if (canonical === vault) return // not a firmlinked tmpdir on this machine — nothing to assert

    const entries = await buildDenyPaths(vault, 'daemon')
    expect(entries).toHaveLength(1) // still ONE note, not one per spelling
    expect(entries[0]!.abs).toBe(join(canonical, 'Private/secret.md'))
    expect(entries[0]!.aliases).toContain(join(vault, 'Private/secret.md'))
    // Both spellings must actually gate, not merely appear in the list.
    expect(isDeniedPath(entries, join(vault, 'Private/secret.md'))).toBe(true)
    expect(isDeniedPath(entries, join(canonical, 'Private/secret.md'))).toBe(
        true,
    )
    // And both must reach the sandbox, which only ever sees absolute paths.
    expect(sandboxDenyRead(entries, vault)).toContain(
        join(vault, 'Private/secret.md'),
    )
})

test("buildDenyPaths: no alias is emitted when the caller's root is already canonical", async () => {
    const vault = await realpath(
        makeVault({ 's.md': '---\nvisibility: hidden\n---\n# S\n' }),
    )
    const entries = await buildDenyPaths(vault, 'daemon')
    expect(entries).toEqual([{ rel: 's.md', abs: join(vault, 's.md') }])
    expect(entries[0]!.aliases).toBeUndefined()
})

// --- The walk's entry budget ---

test('MAX_WALK_ENTRIES is 200_000', () => {
    // Pinned on its own, independent of the mechanism test below. A test that both CHOOSES a bound
    // and asserts against it can never fail; this is the assertion that can.
    expect(MAX_WALK_ENTRIES).toBe(200_000)
})

test("resolveDenyPlan: exceeding the walk's entry budget is undetermined, not a short list", async () => {
    const vault = makeVault({
        'a.md': '---\nvisibility: hidden\n---\n# A\n',
        'b.md': '# B\n',
        'c.md': '# C\n',
        'd.md': '# D\n',
    })
    // Four entries against a bound of 3: the walk stops early, so the restricted set it found is
    // necessarily incomplete and must not be reported as the answer.
    const plan = await resolveDenyPlan(vault, 'daemon', { maxEntries: 3 })
    expect(plan.determined).toBe(false)
    expect(plan.determined === false && plan.reason).toContain('3')
    // Specifically not the shape this whole change exists to prevent.
    expect(plan).not.toMatchObject({ determined: true })
    // The same vault under the real default is answerable, so the refusal is the BOUND talking and
    // not something else about this vault.
    const ok = await resolveDenyPlan(vault, 'daemon')
    expect(ok).toMatchObject({ determined: true })
    expect(ok.determined === true && ok.entries.map(e => e.rel)).toEqual([
        'a.md',
    ])
})

// --- Shapes that segment resolution DE-restricts (a behaviour change, pinned) ---

test('isDeniedPath: a path whose restricted segment is cancelled by `..` is allowed, and reaches nothing hidden', async () => {
    // These four DENIED before segment resolution and ALLOW now, because the restricted path only
    // ever survived in them as a verbatim substring. That is a loosening of a deny path, so it is
    // asserted against what the filesystem actually does rather than against a written expectation:
    // `resolveInVault` resolves `..` lexically (path.resolve), so none of these ever traverses into
    // secret.md — `X/secret.md/../y` simply names `X/y`.
    const vault = makeVault({
        'Private/secret.md':
            '---\nvisibility: hidden\n---\n# Secret\nnuclear codes\n',
        'a/Private/secret.md':
            '---\nvisibility: hidden\n---\n# Secret\nnuclear codes\n',
        'other.md': '# Other\nvisible\n',
        'a/b.md': '# B\nvisible\n',
    })
    const entries = await buildDenyPaths(vault, 'daemon')
    for (const spelling of [
        'Private/secret.md/../other.md', //    -> Private/other.md   (does not exist)
        'Private/secret.md/../../other.md', // -> other.md           (a VISIBLE note)
        'a/Private/secret.md/../b.md', //      -> a/Private/b.md     (does not exist)
        'Private/secret.md/..', //             -> Private            (a directory)
    ]) {
        expect(isDeniedPath(entries, spelling)).toBe(false)
        // ...and the allow is safe: whatever the filesystem gives back, it is never the hidden body.
        // "" stands for "the read failed" (ENOENT/EISDIR) — either way, not the hidden body.
        const got = await readNote(vault, spelling).catch(() => '')
        expect(got).not.toContain('nuclear codes')
    }

    // The control that makes the four above meaningful: cancel a segment that is NOT the restricted
    // one and the path resolves back onto the hidden note, which must still deny.
    expect(isDeniedPath(entries, 'Private/sub/../secret.md')).toBe(true)
    expect(await readNote(vault, 'Private/sub/../secret.md')).toContain(
        'nuclear codes',
    )
})

describe('malformed visibility fails closed', () => {
    const rels = async (vault: string, ch: 'chat' | 'daemon') =>
        (await buildDenyPaths(vault, ch)).map(e => e.rel).sort()

    test('a closed fence whose YAML does not parse is hidden on both channels', async () => {
        const vault = makeVault({
            'broken.md': '---\nvisibility: [hidden\n---\n# Broken\n',
            'open.md': '# Open\n',
        })
        expect(await rels(vault, 'chat')).toEqual(['broken.md'])
        expect(await rels(vault, 'daemon')).toEqual(['broken.md'])
    })

    test('a broken block that never names visibility inherits', async () => {
        const vault = makeVault({
            'linked.md':
                '---\ntags: notes\nreference: [source](https://example.com), [[other]]\n---\n# L\n',
            'priv/linked.md':
                '---\nreference: [source](https://example.com)\n---\n# P\n',
            'quoted.md': '---\n"Visibility": [hidden\n---\n# Q\n',
        })
        await setFolderVisibility(vault, 'priv', 'hidden')
        expect(await rels(vault, 'chat')).toEqual(['priv/linked.md', 'quoted.md'])
    })

    test('a vault whose only broken frontmatter is a markdown link restricts nothing', async () => {
        const vault = makeVault({
            'linked.md': '---\nreference: [site](https://example.com)\n---\n# L\n',
            '.trash/1-old.md': '# Old\n',
        })
        expect(await rels(vault, 'chat')).toEqual([])
        expect(await rels(vault, 'daemon')).toEqual([])
    })

    test('a visibility value that is not a literal is hidden', async () => {
        const vault = makeVault({
            'cased.md': '---\nvisibility: Hidden\n---\n# C\n',
            'list.md': '---\nvisibility: [hidden]\n---\n# L\n',
            'num.md': '---\nvisibility: 3\n---\n# N\n',
            'open.md': '# Open\n',
        })
        expect(await rels(vault, 'chat')).toEqual([
            'cased.md',
            'list.md',
            'num.md',
        ])
    })

    test('an empty visibility key inherits (not denied in a visible folder)', async () => {
        const vault = makeVault({
            'empty.md': '---\nvisibility:\ntitle: x\n---\n# E\n',
            'quoted.md': "---\nvisibility: ''\n---\n# Q\n",
        })
        expect(await rels(vault, 'daemon')).toEqual([])
    })

    test('a base file with nothing in it inherits, one with a broken line 1 is hidden', async () => {
        const vault = makeVault({
            'empty.base.jsonl': '',
            'blank.base.jsonl': '\n \n',
            'broken.base.jsonl': '{"type":"base",\n',
            'padded.base.jsonl': `${' '.repeat(600)}{"type":"base","visibility":"hidden"}\n`,
            'priv/empty.base.jsonl': '',
        })
        await setFolderVisibility(vault, 'priv', 'hidden')
        for (const ch of ['chat', 'daemon'] as const)
            expect(await rels(vault, ch)).toEqual(['broken.base.jsonl', 'padded.base.jsonl', 'priv/empty.base.jsonl'])
    })

    test('a base that opens with a fence and holds no closed block is hidden', async () => {
        const vault = makeVault({
            'line.base.jsonl': '--- x\n{"type":"base","visibility":"hidden"}\n',
            'late.base.jsonl': '\n---\nvisibility: hidden\n---\n',
            'unclosed.base.jsonl': '---\nvisibility: hidden\n',
            'closed.base.jsonl': '---\ntype: base\n---\n',
        })
        expect(await rels(vault, 'chat')).toEqual(['late.base.jsonl', 'line.base.jsonl', 'unclosed.base.jsonl'])
    })

    test('a hidden base emptied by a save under way stays hidden', async () => {
        const vault = makeVault({ 'b.base.jsonl': '', '.trash/1-old.md': '# Old\n' })
        const saved = setTimeout(() => writeFileSync(join(vault, 'b.base.jsonl'), '{"type":"base","visibility":"hidden"}\n'), 5)
        expect(await rels(vault, 'chat')).toEqual(['.trash/1-old.md', 'b.base.jsonl'])
        clearTimeout(saved)
    })

    test('an empty base restricts nothing, the trash included', async () => {
        const vault = makeVault({ 'new.base.jsonl': '', '.trash/1-old.md': '# Old\n' })
        for (const ch of ['chat', 'daemon'] as const) expect(await rels(vault, ch)).toEqual([])
    })

    test('an unclosed opening fence is not frontmatter', async () => {
        const vault = makeVault({
            'unclosed.md': '---\nvisibility: hidden\n# never closed\n',
        })
        expect(await rels(vault, 'daemon')).toEqual([])
    })

    test('visibility: all inside a hidden folder still opens the file', async () => {
        const vault = makeVault({
            'priv/shown.md': '---\nvisibility: all\n---\n# S\n',
            'priv/other.md': '# O\n',
        })
        await setFolderVisibility(vault, 'priv', 'hidden')
        expect(await rels(vault, 'chat')).toEqual(['priv/other.md'])
    })
})

describe('.trash in a restricted vault', () => {
    test('trash files are denied on both channels when anything else is restricted', async () => {
        const vault = makeVault({
            'secret.md': '---\nvisibility: hidden\n---\n# S\n',
            '.trash/123-x/inner.md': '# Inner\n',
        })
        for (const ch of ['chat', 'daemon'] as const)
            expect((await buildDenyPaths(vault, ch)).map(e => e.rel)).toContain(
                '.trash/123-x/inner.md',
            )
    })

    test('a vault with no restrictions keeps an empty deny list despite a trash file', async () => {
        const vault = makeVault({
            'a.md': '# A\n',
            '.trash/123-x/inner.md': '# Inner\n',
        })
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        expect(await buildDenyPaths(vault, 'daemon')).toEqual([])
    })

    test('a chat-only rule hides the trash from daemon only', async () => {
        const vault = makeVault({
            'draft.md': '---\nvisibility: chat-only\n---\n# D\n',
            '.trash/1-x.md': '# T\n',
        })
        // chat: nothing restricted outside trash, so the trash adds nothing
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        expect((await buildDenyPaths(vault, 'daemon')).map(e => e.rel)).toContain(
            '.trash/1-x.md',
        )
    })
})

describe('trash when a folder rule restricts but the folder is gone', () => {
    test('the trash is denied on every channel the rule restricts', async () => {
        const vault = makeVault({
            'Private/a.md': '# A\n',
            '.trash/1-Private/a.md': '# A\n',
        })
        await setFolderVisibility(vault, 'Private', 'hidden')
        rmSync(join(vault, 'Private'), { recursive: true })
        for (const ch of ['chat', 'daemon'] as const)
            expect((await buildDenyPaths(vault, ch)).map(e => e.rel)).toContain(
                '.trash/1-Private/a.md',
            )
    })

    test('a chat-only folder rule restricts the trash for daemon only', async () => {
        const vault = makeVault({
            'Draft/a.md': '# A\n',
            '.trash/1-Draft/a.md': '# A\n',
        })
        await setFolderVisibility(vault, 'Draft', 'chat-only')
        rmSync(join(vault, 'Draft'), { recursive: true })
        expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel)).toEqual([])
        expect((await buildDenyPaths(vault, 'daemon')).map(e => e.rel)).toContain(
            '.trash/1-Draft/a.md',
        )
    })

    test('an all-valued folder rule restricts nothing, so the trash stays empty', async () => {
        const vault = makeVault({
            '.settings': 'folderVisibility: {Open: all}\n',
            'Open/a.md': '# A\n',
            '.trash/1-x/a.md': '# A\n',
        })
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        expect(await buildDenyPaths(vault, 'daemon')).toEqual([])
    })
})

describe('frontmatter longer than 64 KiB', () => {
    const big = (closing: boolean) =>
        '---\nvisibility: hidden\nnote: ' +
        'a'.repeat(64 * 1024 + 1) +
        (closing ? '\n---\n# Big\n' : '\n')

    test('with no closing fence in the first 64 KiB it counts as hidden', async () => {
        const vault = makeVault({ 'big.md': big(true), 'open.md': '# Open\n' })
        expect((await buildDenyPaths(vault, 'daemon')).map(e => e.rel)).toEqual([
            'big.md',
        ])
    })

    test('a normal closed frontmatter is unaffected', async () => {
        const vault = makeVault({
            'ok.md': '---\ntitle: hi\n---\n# ok\n' + 'x'.repeat(70000),
        })
        expect(await buildDenyPaths(vault, 'daemon')).toEqual([])
    })
})

describe('visibilityRefusalMessage wording', () => {
    test('names the count, says single files cannot be held yet, and offers another agent or unhiding', async () => {
        const { visibilityRefusalMessage } = await import('../src/visibility')
        const text = visibilityRefusalMessage('OpenClaw', 3)
        expect(text).toContain('3 notes')
        expect(text).toContain('OpenClaw')
        expect(text).toContain('cannot yet keep')
        expect(text).toContain('single files')
        expect(text.toLowerCase()).toContain('another agent')
        expect(text.toLowerCase()).toContain('unhide')
        expect(text).not.toContain('switch to Claude Code')
    })
})

describe('an unreadable settings file', () => {
    const asRoot = process.getuid?.() === 0

    test.skipIf(asRoot)(
        'strict reader throws and readFolderVisibilityResult is not ok',
        async () => {
            const vault = makeVault({
                '.settings': 'folderVisibility:\n    P: hidden\n',
                'P/secret.md': '# S\n',
            })
            const file = join(vault, '.settings')
            chmodSync(file, 0o000)
            try {
                await expect(
                    readVaultSettingsDoc(vault, { strict: true }),
                ).rejects.toThrow(VaultSettingsParseError)
                await expect(
                    readVaultSettingsDoc(vault, { strict: true }),
                ).rejects.toThrow('could not be read')
                expect(await readVaultSettingsDoc(vault)).toBeNull()
                const res = await readFolderVisibilityResult(vault)
                expect(res.ok).toBe(false)
            } finally {
                chmodSync(file, 0o644)
            }
        },
    )

    test('a vault with no settings still reads as empty', async () => {
        const vault = makeVault({ 'a.md': '# A\n' })
        expect(await readVaultSettingsDoc(vault, { strict: true })).toBeNull()
        const res = await readFolderVisibilityResult(vault)
        expect(res).toEqual({ ok: true, map: {} })
    })
})

describe('a note the walk cannot read', () => {
    const asRoot = process.getuid?.() === 0

    test.skipIf(asRoot)('a mode-000 note and a mode-000 base read as hidden', async () => {
        const vault = makeVault({
            'ok.md': '# ok\n',
            'locked.md': '---\ntitle: x\n---\n# locked\n',
            'locked.base.jsonl': '{"type":"base","view":"table"}\n',
        })
        const files = ['locked.md', 'locked.base.jsonl'].map(f => join(vault, f))
        for (const f of files) chmodSync(f, 0o000)
        try {
            const denied = (await buildDenyPaths(vault, 'chat')).map(e => e.rel)
            expect(denied.sort()).toEqual(['locked.base.jsonl', 'locked.md'])
        } finally {
            for (const f of files) chmodSync(f, 0o644)
        }
    })
})
