// core/test/visibilityDisk.test.ts
// A hidden folder is the folder the disk says it is: a disk that is not mounted when a chat starts, and a
// folder named in another case, another Unicode form or through a link, are each the same hidden folder.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { holds } from './support/agentRules'
import { tempDir } from './helpers'
import { areApart, foldCase, ignoresCase, makeNameFold, nameFoldFor } from '../src/diskNames'
import { resolveConfinement } from '../src/agentBackends/confinement'
import { SANDBOX_EXEC_PATH } from '../src/agentBackends/sandboxWrapper'
import {
    buildAgentDeny,
    buildDenyPaths,
    buildSandboxDenyPaths,
    fileRestrictedNow,
    findDeniedEntry,
    hidesAnything,
    normalizeForCompare,
    resolveFolderVisibility,
    resolveVisibility,
    sameStem,
    sandboxDenyRead,
    sandboxFailIfUnavailable,
    unseenForms,
} from '../src/visibility'
import { folderRestricted } from '../src/visibilityFilter'
import { buildChatSandboxOption } from '../src/chat/spawn'
import { useTempHome } from './support/tempHome'
import { createServer } from '../src/server'
import { ownFolderRule } from '../src/visibility'
import { carryFolderRules, withMovedFolderRules } from '../src/movedFolderRules'
import { setFolderVisibility } from '../src/settings'
import { ownerFetch } from './support/ownerFetch'

useTempHome()

const darwin = process.platform === 'darwin' && existsSync(SANDBOX_EXEC_PATH)
const onMac = darwin ? test : test.skip

/** A vault with one hidden note and the given folder rules. */
function vaultWith(rules: Record<string, string>): string {
    const vault = realpathSync(tempDir('vis-disk-'))
    writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\nSENTINEL\n')
    writeFileSync(join(vault, 'pub.md'), 'visible')
    writeFileSync(join(vault, '.settings'), `folderVisibility:\n${Object.entries(rules).map(([k, v]) => `  ${k}: ${v}\n`).join('')}`)
    return vault
}

/** Whether the disk the temp folders are on opens a name in another case. */
function diskIgnoresCase(): boolean {
    const dir = realpathSync(tempDir('vis-case-'))
    writeFileSync(join(dir, 'a.txt'), '')
    return existsSync(join(dir, 'A.TXT'))
}
const caseInsensitive = diskIgnoresCase()
const onCaseBlind = caseInsensitive ? test : test.skip
const onMacCaseBlind = darwin && caseInsensitive ? test : test.skip

describe('a hidden folder on a disk that is not mounted yet', () => {
    test('is in the deny list by its own spelling, with its git folder, before it exists', async () => {
        const vault = vaultWith({ Archive: 'hidden' })
        const entries = await buildDenyPaths(vault, 'chat')
        const list = sandboxDenyRead(entries, vault)
        expect(list).toContain(join(vault, 'Archive'))
        expect(list).toContain(join(vault, 'Archive', '.git'))
        // the disk comes back: the same list names what is on it
        mkdirSync(join(vault, 'Archive', '.git'), { recursive: true })
        writeFileSync(join(vault, 'Archive', '.git', 'HEAD'), 'ref: refs/heads/main\n')
        expect(buildSandboxDenyPaths(entries, vault)).toEqual(expect.arrayContaining([join(vault, 'Archive', '.git')]))
    })

    test('is in the deny list when it is a link that leads nowhere yet, by where it leads', async () => {
        const vault = vaultWith({ Archive: 'hidden' })
        const gone = join(realpathSync(tempDir('vis-gone-')), 'Volumes', 'Disk')
        symlinkSync(gone, join(vault, 'Archive'))
        const list = sandboxDenyRead(await buildDenyPaths(vault, 'chat'), vault)
        expect(list).toContain(join(vault, 'Archive'))
        expect(list).toContain(gone)
        expect(list).toContain(join(gone, '.git'))
    })

    test('a rule on a folder with nothing in it adds no note entry, and still leaves the vault hiding that folder', async () => {
        const vault = realpathSync(tempDir('vis-empty-'))
        mkdirSync(join(vault, 'Archive'))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Archive: hidden\n')
        const entries = await buildDenyPaths(vault, 'chat')
        expect(entries).toEqual([])
        expect(hidesAnything(entries)).toBe(true)
        expect(sandboxFailIfUnavailable(entries)).toBe(true)
        const list = buildSandboxDenyPaths(entries, vault)
        expect(list).toContain(join(vault, 'Archive'))
        expect(list).toContain(join(vault, 'Archive', '.git'))
    })

    test('a chat in a vault whose only hidden folder is empty still runs sandboxed', async () => {
        const vault = realpathSync(tempDir('vis-empty-chat-'))
        mkdirSync(join(vault, 'Archive'))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Archive: hidden\n')
        const option = buildChatSandboxOption(await buildDenyPaths(vault, 'chat'), vault) as {
            filesystem: { denyRead: string[] }
        }
        expect(option).toBeDefined()
        expect(holds(option.filesystem.denyRead, join(vault, 'Archive', '.git', 'HEAD'))).toBe(true)
    })

    test('a vault with no rule hides nothing', async () => {
        const vault = realpathSync(tempDir('vis-none-'))
        writeFileSync(join(vault, 'a.md'), 'x')
        const entries = await buildDenyPaths(vault, 'chat')
        expect(hidesAnything(entries)).toBe(false)
        expect(buildSandboxDenyPaths(entries, vault)).toEqual([])
    })

    test('a folder that holds files is not listed as unseen', async () => {
        const vault = vaultWith({ Archive: 'hidden' })
        mkdirSync(join(vault, 'Archive'))
        writeFileSync(join(vault, 'Archive', 'a.md'), 'x')
        expect(unseenForms(await buildDenyPaths(vault, 'chat'))).toEqual([])
    })

    /** Resolves the confinement of a vault, then brings the disk back: a repository and a file appear. */
    async function mountedAfter(vault: string) {
        const c = await resolveConfinement('opencode', vault, 'opencode')
        if (c.kind !== 'wrapped') throw new Error(JSON.stringify(c))
        mkdirSync(join(vault, 'Archive', '.git'), { recursive: true })
        writeFileSync(join(vault, 'Archive', '.git', 'HEAD'), 'ref: refs/heads/main\n')
        writeFileSync(join(vault, 'Archive', 'old.md'), 'SENTINEL-OLD')
        return (path: string) =>
            Bun.spawnSync([SANDBOX_EXEC_PATH, '-f', c.profilePath, '/bin/cat', path], { cwd: vault, stderr: 'pipe' })
    }

    onMac('stays closed to a chat started before the disk came back', async () => {
        const run = await mountedAfter(vaultWith({ Archive: 'hidden' }))
        for (const p of ['Archive/.git/HEAD', 'Archive/old.md']) {
            const r = run(p)
            expect(r.exitCode, p).not.toBe(0)
            expect(String(r.stdout)).not.toContain('SENTINEL-OLD')
        }
        expect(run('pub.md').exitCode).toBe(0)
    })

    onMac('stays closed to a chat started before the disk came back when that folder is the only thing hidden', async () => {
        const vault = realpathSync(tempDir('vis-only-'))
        writeFileSync(join(vault, 'pub.md'), 'visible')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Archive: hidden\n')
        const run = await mountedAfter(vault)
        for (const p of ['Archive/.git/HEAD', 'Archive/old.md']) {
            const r = run(p)
            expect(r.exitCode, p).not.toBe(0)
            expect(String(r.stdout)).not.toContain('SENTINEL-OLD')
        }
        expect(Bun.spawnSync(['/bin/cat', join(vault, 'Archive/old.md')]).stdout.toString()).toBe('SENTINEL-OLD')
        expect(run('pub.md').exitCode).toBe(0)
    })
})

describe('a hidden folder named the way the disk names it', () => {
    onMacCaseBlind('the Seatbelt rule for a folder holds it spelled in another case or Unicode form', async () => {
        const vault = realpathSync(tempDir('vis-sbx-'))
        const profile = join(vault, 'p.sb')
        writeFileSync(
            profile,
            `(version 1)\n(allow default)\n(deny file-read* (subpath ${JSON.stringify(join(vault, 'archive'))}))\n` +
                `(deny file-read* (subpath ${JSON.stringify(join(vault, 'cafe\u0301'))}))\n`,
        )
        for (const name of ['Archive', 'caf\u00e9']) {
            mkdirSync(join(vault, name))
            writeFileSync(join(vault, name, 'a.md'), 'SENTINEL')
            const r = Bun.spawnSync([SANDBOX_EXEC_PATH, '-f', profile, '/bin/cat', join(vault, name, 'a.md')], { stderr: 'pipe' })
            expect(r.exitCode, name).not.toBe(0)
        }
    })

    test('a fold ignores case only where the disk does, and always unites Unicode forms', () => {
        const blind = makeNameFold(true)
        const exact = makeNameFold(false)
        expect(blind('Private')).toBe(blind('PRIVATE'))
        expect(exact('Private')).not.toBe(exact('PRIVATE'))
        expect(exact('café')).toBe(exact('café'))
        expect(blind('CAFÉ')).toBe(blind('café'))
    })

    onCaseBlind('a link that leads nowhere does not make the disk read as case-sensitive', () => {
        const dir = realpathSync(tempDir('vis-dangling-'))
        symlinkSync(join(dir, 'nowhere'), join(dir, 'a-link'))
        expect(ignoresCase(dir)).toBe(true)
    })

    test('a folder that cannot be listed reads as ignoring case', () => {
        expect(ignoresCase(join(realpathSync(tempDir('vis-nolist-')), 'absent'))).toBe(true)
    })

    test('the fold of the temp disk is found once and matches what the disk does', () => {
        const dir = realpathSync(tempDir('vis-fold-'))
        writeFileSync(join(dir, 'Probe.md'), '')
        const fold = nameFoldFor(dir)
        expect(fold('Probe') === fold('PROBE')).toBe(caseInsensitive)
        expect(nameFoldFor(dir)).toBe(fold)
    })

    test('a rule matches a folder spelled in another case or Unicode form through the fold', () => {
        const rules = { Private: 'hidden' as const, 'café': 'chat-only' as const }
        const fold = makeNameFold(true)
        expect(resolveFolderVisibility('PRIVATE/sub', rules, fold)).toBe('hidden')
        expect(resolveFolderVisibility('café/x', rules, fold)).toBe('chat-only')
        expect(resolveVisibility('private/a.md', undefined, rules, fold)).toBe('hidden')
        // without a fold the comparison is exact
        expect(resolveFolderVisibility('PRIVATE/sub', rules)).toBe('all')
    })

    test('two keys one disk name hold the stricter rule', () => {
        const rules = { Private: 'chat-only' as const, private: 'hidden' as const }
        expect(resolveFolderVisibility('PRIVATE', rules, makeNameFold(true))).toBe('hidden')
    })

    onCaseBlind('a rule written in another case than the folder hides its notes', async () => {
        const vault = realpathSync(tempDir('vis-rulecase-'))
        mkdirSync(join(vault, 'Private'))
        writeFileSync(join(vault, 'Private', 'a.md'), 'x')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  private: hidden\n')
        expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel)).toEqual(['Private/a.md'])
    })

    onCaseBlind('the gate for a write into a folder answers for the folder in any case', async () => {
        const vault = vaultWith({ Private: 'hidden' })
        mkdirSync(join(vault, 'Private'))
        const restricted = await folderRestricted(vault, 'chat')
        expect(restricted('Private')).toBe(true)
        expect(restricted('PRIVATE')).toBe(true)
        expect(restricted('private/sub')).toBe(true)
        expect(restricted('Other')).toBe(false)
    })

    test('the gate for a write into a folder answers for a folder in another Unicode form', async () => {
        const vault = vaultWith({ 'café': 'hidden' })
        const restricted = await folderRestricted(vault, 'chat')
        expect(restricted('café')).toBe(true)
        expect(restricted('café/sub')).toBe(true)
    })

    test('the gate for a write into a folder follows a link on the way to the folder it leads to', async () => {
        const vault = vaultWith({ Private: 'hidden' })
        mkdirSync(join(vault, 'Private'))
        symlinkSync(join(vault, 'Private'), join(vault, 'shortcut'))
        const restricted = await folderRestricted(vault, 'chat')
        expect(restricted('shortcut')).toBe(true)
        expect(restricted('shortcut/new-folder')).toBe(true)
        expect(restricted('elsewhere')).toBe(false)
    })
})

describe('the file tree marks a folder the way the disk names it', () => {
    /** The tree the app shows for a vault holding `folder/x.md` under the given `.settings` rules. */
    async function treeOf(folder: string, rules: string): Promise<Array<Record<string, unknown>>> {
        const vault = realpathSync(tempDir('vis-tree-'))
        mkdirSync(join(vault, folder))
        writeFileSync(join(vault, folder, 'x.md'), 'x')
        writeFileSync(join(vault, '.settings'), `folderVisibility:\n  ${rules}\n`)
        const server = createServer({ vault, port: 0 })
        try {
            return await (await ownerFetch(`http://localhost:${server.port}/tree`)).json()
        } finally {
            server.stop(true)
        }
    }

    test('a rule written in another Unicode form marks the folder and its notes', async () => {
        const tree = await treeOf('caf\u00e9', 'cafe\u0301: hidden')
        expect(tree).toContainEqual({ path: 'caf\u00e9', kind: 'dir', visibility: 'hidden', ownVisibility: 'hidden' })
        expect(tree).toContainEqual({ path: 'caf\u00e9/x.md', kind: 'file', visibility: 'hidden' })
    })

    onCaseBlind('a rule written in another case marks the folder and its notes', async () => {
        const tree = await treeOf('private', 'Private: hidden')
        expect(tree).toContainEqual({ path: 'private', kind: 'dir', visibility: 'hidden', ownVisibility: 'hidden' })
        expect(tree).toContainEqual({ path: 'private/x.md', kind: 'file', visibility: 'hidden' })
    })

    test('a folder no rule names is not marked', async () => {
        const tree = await treeOf('open', 'Private: hidden')
        expect(tree).toContainEqual({ path: 'open', kind: 'dir' })
        expect(tree).toContainEqual({ path: 'open/x.md', kind: 'file' })
    })

    test('the rule on a folder itself is found through the fold only', () => {
        const rules = { Private: 'hidden' as const }
        expect(ownFolderRule('private', rules, makeNameFold(true))).toBe('hidden')
        expect(ownFolderRule('private', rules)).toBeUndefined()
        expect(ownFolderRule('private/sub', rules, makeNameFold(true))).toBeUndefined()
    })
})

// Names the macOS disk opens as one file though lower case tells them apart, first the one a rule or note has.
const SPELLINGS: [string, string][] = [
    ['Secret', '\u017fecret'],
    ['Stra\u00dfe', 'STRASSE'],
    ['Stra\u00dfe', 'stra\u1e9ee'],
    ['\u039f\u03b4\u03cc\u03c2', '\u039f\u0394\u039f\u0301\u03a3'],
    ['file', '\ufb01le'],
    ['Kelvin', '\u212aelvin'],
]

describe('names the disk reads as one beyond upper and lower case', () => {
    test('have one key', () => {
        for (const [a, b] of SPELLINGS) {
            expect(foldCase(b), b).toBe(foldCase(a))
            expect(normalizeForCompare(`x/${b}.md`), b).toBe(normalizeForCompare(`X/${a}.md`))
        }
        expect(foldCase('Secret')).toBe('secret')
        expect(foldCase('caf\u00e9')).not.toBe(foldCase('cafe'))
        // two names on every disk
        expect(foldCase('k\u0131r')).not.toBe(foldCase('kir'))
    })

    onMacCaseBlind('are what this disk opens as one file', () => {
        const dir = realpathSync(tempDir('vis-letters-'))
        for (const [a, b] of SPELLINGS) {
            writeFileSync(join(dir, a), '')
            expect(existsSync(join(dir, b)), b).toBe(true)
        }
        writeFileSync(join(dir, 'k\u0131r'), '')
        expect(existsSync(join(dir, 'kir'))).toBe(false)
    })

    test('a folder keeps its rule when one with a dotless i in its place is shown or moved', async () => {
        const vault = vaultWith({ 'k\u0131r': 'hidden' })
        for (const name of ['kir', 'k\u0131r']) {
            mkdirSync(join(vault, name))
            writeFileSync(join(vault, name, 'a.md'), 'x')
        }
        expect(await setFolderVisibility(vault, 'kir', null)).toBe(true)
        expect(await carryFolderRules(vault, 'kir', 'other')).toBeNull()
        expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel)).toContain('k\u0131r/a.md')
    })

    onMacCaseBlind('a rule written with other letters is replaced, cleared and carried with its folder', async () => {
        for (const act of ['clear', 'move'] as const) {
            const vault = vaultWith({ STRASSE: 'hidden' })
            mkdirSync(join(vault, 'Stra\u00dfe'))
            writeFileSync(join(vault, 'Stra\u00dfe', 'a.md'), 'x')
            const rules = () => parse(readFileSync(join(vault, '.settings'), 'utf8'))?.folderVisibility ?? {}
            if (act === 'clear') {
                await setFolderVisibility(vault, 'Stra\u00dfe', null)
                expect(rules()).toEqual({})
            } else {
                const carried = await carryFolderRules(vault, 'Stra\u00dfe', 'Other')
                renameSync(join(vault, 'Stra\u00dfe'), join(vault, 'Other'))
                await carried!.done()
                expect(rules()).toEqual({ Other: 'hidden' })
            }
        }
    })

    onMacCaseBlind('a rule written with other letters is carried also when the folder has already moved', async () => {
        const vault = vaultWith({ STRASSE: 'hidden' })
        mkdirSync(join(vault, 'Elsewhere'))
        writeFileSync(join(vault, 'Elsewhere', 'a.md'), 'x')
        await (await carryFolderRules(vault, 'Stra\u00dfe', 'Elsewhere'))!.done()
        expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel)).toContain('Elsewhere/a.md')
    })

    test('two folders that only some disks tell apart are two where the disk has them as two', () => {
        const disk = (inodes: Record<string, number>) => (path: string) => (path in inodes ? { dev: 1, ino: inodes[path]! } : null)
        const two = disk({ '/v/Masse': 1, '/v/Ma\u00dfe': 2 })
        expect(areApart('/v', 'Masse', 'Ma\u00dfe', two)).toBe(true)
        expect(areApart('/v', 'Masse/a', 'Ma\u00dfe', two)).toBe(true)
        expect(areApart('/v', 'Masse', 'MASSE', two)).toBe(false)
        expect(areApart('/v', 'Masse', 'Other', two)).toBe(false)
        expect(areApart('/v', '\u03bf\u03c2', '\u03bf\u03c3', disk({ '/v/\u03bf\u03c2': 1, '/v/\u03bf\u03c3': 2 }))).toBe(true)
        // only one is there: the disk does not open it by the other name
        expect(areApart('/v', 'Masse', 'Ma\u00dfe', disk({ '/v/Masse': 1 }))).toBe(true)
        expect(areApart('/v', 'Masse', 'Ma\u00dfe', disk({ '/v/Masse': 1, '/v/Ma\u00dfe': 1 }))).toBe(false)
        expect(areApart('/v', 'Masse', 'Ma\u00dfe', disk({}))).toBe(false)
    })

    test('a rule is replaced only by one for the same folder', async () => {
        const vault = vaultWith({ Private: 'hidden', 'Ma\u00dfe': 'hidden' })
        const rules = () => parse(readFileSync(join(vault, '.settings'), 'utf8')).folderVisibility
        // a key that starts with `./` or `/` is matched to no folder, so it takes no other one's place
        for (const path of ['./Private/', '/Private']) await setFolderVisibility(vault, path, 'chat-only')
        expect(rules().Private).toBe('hidden')
        // neither folder is there to ask about
        await setFolderVisibility(vault, 'Masse', null)
        expect(rules()['Ma\u00dfe']).toBe('hidden')
    })

    test('a move leaves the entries of a folder the disk keeps apart', () => {
        const config: Record<string, unknown> = { folderVisibility: { 'Ma\u00dfe': 'hidden', Masse: 'chat-only' } }
        const move = { from: ['Masse'], to: 'Other', apart: (path: string, key: string) => path !== key && [path, key].some(p => p === 'Ma\u00dfe') }
        expect(withMovedFolderRules(config, move, foldCase).folderVisibility).toEqual({ 'Ma\u00dfe': 'hidden', Other: 'chat-only' })
    })

    test('a move never joins the rules of two folders that only some disks tell apart', () => {
        const moved = (folderVisibility: Record<string, string>, from: string, to: string) =>
            withMovedFolderRules({ folderVisibility } as Record<string, unknown>, { from: [from], to }, foldCase).folderVisibility
        expect(moved({ 'X/Masse': 'hidden', 'X/Ma\u00dfe': 'hidden' }, 'X', 'Y')).toEqual({ 'Y/Masse': 'hidden', 'Y/Ma\u00dfe': 'hidden' })
        // an entry left over from a folder that is gone does not stand in for the one that moves in
        expect(moved({ 'Ma\u00dfe': 'chat-only', P: 'hidden' }, 'P', 'Masse')).toEqual({ 'Ma\u00dfe': 'hidden', Masse: 'hidden' })
        expect(moved({ 'X/Private': 'chat-only', 'X/private': 'hidden' }, 'X', 'Y')).toEqual({ 'Y/Private': 'hidden' })
    })

    test('a folder that moves into a hidden one the disk keeps apart takes its level', () => {
        const config: Record<string, unknown> = { folderVisibility: { 'Ma\u00dfe': 'hidden', 'Masse/x': 'chat-only' } }
        const apart = (path: string, key: string) => path.startsWith('Masse') !== key.startsWith('Masse')
        const moved = withMovedFolderRules(config, { from: ['Masse/x'], to: 'Ma\u00dfe/x', apart }, foldCase)
        expect(moved.folderVisibility).toEqual({ 'Ma\u00dfe': 'hidden', 'Ma\u00dfe/x': 'hidden' })
    })

    onCaseBlind('a name that holds a dotless i does not make the disk read as case-sensitive', () => {
        const dir = realpathSync(tempDir('vis-dotless-'))
        writeFileSync(join(dir, '\u0131\u015f\u0131k.md'), '')
        expect(ignoresCase(dir)).toBe(true)
    })

    test('a hidden note is found by any of them', async () => {
        const vault = vaultWith({})
        for (const [a] of SPELLINGS) writeFileSync(join(vault, `${a}.md`), '---\nvisibility: hidden\n---\nx')
        const denied = await buildDenyPaths(vault, 'chat')
        for (const [, b] of SPELLINGS) expect(findDeniedEntry(denied, `${b}.md`), b).toBeDefined()
    })

    onMacCaseBlind('a rule written with one hides the folder that has the other', async () => {
        for (const [folder, rule] of SPELLINGS) {
            const vault = realpathSync(tempDir('vis-ruleletter-'))
            mkdirSync(join(vault, folder))
            writeFileSync(join(vault, folder, 'a.md'), 'x')
            writeFileSync(join(vault, '.settings'), `folderVisibility:\n  ${rule}: hidden\n`)
            expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel.normalize('NFC')), rule).toEqual([`${folder}/a.md`.normalize('NFC')])
            expect((await folderRestricted(vault, 'chat'))(folder), rule).toBe(true)
        }
    })
})

describe('a file beside a hidden one whose name differs only as the disk ignores', () => {
    const HIDDEN = '---\nvisibility: hidden\n---\nx'
    // the hidden note, and the file that takes its level
    const pairs: [string, string][] = [
        ['scan.png.md', 'Scan.png'],
        ['draw.md', 'Draw.draw'],
        ['caf\u00e9.md', 'cafe\u0301.png'],
    ]

    onCaseBlind('is hidden with it, in the list and in the check of one file', async () => {
        for (const [note, file] of pairs) {
            const vault = realpathSync(tempDir('vis-beside-'))
            writeFileSync(join(vault, note), HIDDEN)
            writeFileSync(join(vault, file), 'x')
            writeFileSync(join(vault, 'other.png'), 'x')
            const denied = await buildDenyPaths(vault, 'chat')
            expect(findDeniedEntry(denied, file), file).toBeDefined()
            expect(findDeniedEntry(denied, 'other.png')).toBeUndefined()
            expect(await fileRestrictedNow(vault, file, 'chat'), file).toBe(true)
            expect(await fileRestrictedNow(vault, 'other.png', 'chat')).toBe(false)
        }
    })

    onCaseBlind('the note of a picture that leads to a hidden file is hidden in any case', async () => {
        const vault = vaultWith({ Private: 'hidden' })
        mkdirSync(join(vault, 'Private'))
        writeFileSync(join(vault, 'Private', 'p.png'), 'x')
        symlinkSync(join(vault, 'Private', 'p.png'), join(vault, 'Photo.png'))
        writeFileSync(join(vault, 'photo.png.md'), 'x')
        expect(findDeniedEntry(await buildDenyPaths(vault, 'chat'), 'photo.png.md')).toBeDefined()
    })

    test('two names are one through the fold only', () => {
        expect(sameStem('a/Scan.png', 'A/scan.png.md', makeNameFold(true))).toBe(true)
        expect(sameStem('a/Scan.png', 'a/scan.png.md', makeNameFold(false))).toBe(false)
        expect(sameStem('a/scan.png', 'b/scan.png.md', makeNameFold(true))).toBe(false)
    })

    onMacCaseBlind('the trash is closed when its folder has another spelling on the disk', async () => {
        for (const name of ['.Trash', '.tra\u017fh']) {
            const vault = vaultWith({})
            mkdirSync(join(vault, name))
            writeFileSync(join(vault, name, '1700000000000-gone.md'), 'x')
            expect(findDeniedEntry(await buildDenyPaths(vault, 'chat'), '.trash/1700000000000-gone.md'), name).toBeDefined()
        }
    })

    onMacCaseBlind('a big trash in another spelling is a few patterns for the sandbox too', async () => {
        const vault = vaultWith({})
        mkdirSync(join(vault, '.Trash'))
        for (let i = 0; i < 300; i++) writeFileSync(join(vault, '.Trash', `17000000${String(i).padStart(5, '0')}-gone.md`), 'x')
        const list = buildAgentDeny(await buildDenyPaths(vault, 'chat'))
        expect(list.filter(r => r.includes('gone.md'))).toEqual([])
        expect(list.some(r => r.includes('/.Trash/1700000000299-*'))).toBe(true)
    })

    test('the trash is closed for a folder whose only hidden notes were deleted into it', async () => {
        const vault = realpathSync(tempDir('vis-trashrule-'))
        mkdirSync(join(vault, 'Private'))
        mkdirSync(join(vault, '.tra\u017fh'))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        writeFileSync(join(vault, '.tra\u017fh', '1700000000000-secret.md'), 'x')
        expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel)).toContain('.tra\u017fh/1700000000000-secret.md')
    })
})

describe('a rule on a folder named like what every object has', () => {
    const NAMES = ['constructor', 'toString', '__proto__']

    test('hides its notes, and without a rule the folder is open', async () => {
        const vault = realpathSync(tempDir('vis-proto-'))
        for (const name of [...NAMES, 'valueOf']) {
            mkdirSync(join(vault, name))
            writeFileSync(join(vault, name, 'a.md'), 'x')
        }
        writeFileSync(join(vault, '.settings'), `folderVisibility:\n${NAMES.map(n => `  ${n}: hidden\n`).join('')}`)
        expect((await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()).toEqual(NAMES.map(n => `${n}/a.md`).sort())
        expect((await folderRestricted(vault, 'chat'))('constructor')).toBe(true)
        // plain settings in memory, with a fold and without
        for (const fold of [undefined, makeNameFold(true), makeNameFold(false)]) {
            expect(resolveFolderVisibility('constructor', {}, fold)).toBe('all')
            expect(resolveFolderVisibility('constructor/sub', { constructor: 'hidden' } as Record<string, 'hidden'>, fold)).toBe('hidden')
        }
    })
})

describe('a git folder stored in capitals', () => {
    onCaseBlind('is closed as one in a hidden folder, like `.git`, not file by file', async () => {
        const listed = async (git: string) => {
            const vault = realpathSync(tempDir('vis-git-'))
            mkdirSync(join(vault, 'Box', git, 'objects'), { recursive: true })
            writeFileSync(join(vault, 'Box', git, 'HEAD'), 'ref: refs/heads/main\n')
            writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Box: hidden\n')
            const entries = await buildDenyPaths(vault, 'chat')
            // an object git writes later is closed too
            return [entries.map(e => e.rel), findDeniedEntry(entries, `Box/${git}/objects/later`) !== undefined]
        }
        expect(await listed('.git')).toEqual([['Box/.git'], true])
        expect(await listed('.GIT')).toEqual([['Box/.git'], true])
    })
})
