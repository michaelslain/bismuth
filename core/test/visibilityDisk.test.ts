// core/test/visibilityDisk.test.ts
// A hidden folder is the folder the disk says it is: a disk that is not mounted when a chat starts, and a
// folder named in another case, another Unicode form or through a link, are each the same hidden folder.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { holds } from './support/agentRules'
import { tempDir } from './helpers'
import { ignoresCase, makeNameFold, nameFoldFor } from '../src/diskNames'
import { resolveConfinement } from '../src/agentBackends/confinement'
import { SANDBOX_EXEC_PATH } from '../src/agentBackends/sandboxWrapper'
import {
    buildDenyPaths,
    buildSandboxDenyPaths,
    hidesAnything,
    resolveFolderVisibility,
    resolveVisibility,
    sandboxDenyRead,
    sandboxFailIfUnavailable,
    unseenForms,
} from '../src/visibility'
import { folderRestricted } from '../src/visibilityFilter'
import { buildChatSandboxOption } from '../src/chat/spawn'
import { useTempHome } from './support/tempHome'
import { createServer } from '../src/server'
import { ownFolderRule } from '../src/visibility'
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
