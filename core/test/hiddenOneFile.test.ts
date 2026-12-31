// A note that is hidden stays hidden whichever name, text encoding or vault an agent comes to it by.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { guardOthersSettings, guardSearches, guardWrites } from '../src/agentWriteGuard'
import { writeReach } from '../src/agentWriteReach'
import { claudeRules } from '../src/claudeRules'
import { agentSettingsDir } from '../src/claudeArgs'
import { asideFolder, copiesFolder, copiesRoot } from '../src/hiddenFreeCopy'
import { withFileLock } from '../src/files'
import { moveWithLinks } from '../src/linkFix/moveLinks'
import { getFileAccess } from '../src/fileAccess'
import { holdNote } from '../src/noteWriteLock'
import { guardOutsideWrites, unguardOutsideWrites } from '../src/outsideWrite'
import { loadShownNotes } from '../src/shownMemory'
import { evaluateStatusBar } from '../src/statusBarEval'
import { normalizeStatusBar } from '../src/statusBarItems'
import { gateCliArgs } from '../src/visibilityCliGate'
import { hiddenBy } from '../src/visibilityFilter'
import { OTHERS_SHUT } from '../src/shellKey'
import { buildAgentDeny, buildDenyPaths, changedElsewhere, claudeSandboxDenyRead, foldedOfOthers, frontmatterVisibility, hasSecondName, hidesAnything, isDeniedPath, isInInnerVault, sandboxDenyRead, sandboxDenyWrite, visibilityOfBytes, withOtherVaults, secondNamesOfOthers, settingsOfOthers, shutPlacesOfOthers } from '../src/visibility'
import { makeVault, tempDir } from './helpers'
import { holds, ruled } from './support/agentRules'
import { useOwnTemp } from './support/ownTemp'

useOwnTemp()

const RULES = 'folderVisibility:\n  Private: hidden\n  Chat: chat-only\n'
const HIDDEN = '---\nvisibility: hidden\n---\nx'
const prior = process.env.BISMUTH_DAEMON_DIR
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('one-file-daemon-')
})
afterEach(() => {
    if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = prior
})
const listFile = () => join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json')
const register = (...vaults: string[]) => writeFileSync(listFile(), JSON.stringify(vaults))
const vaultWith = (files: Record<string, string> = {}) => realpathSync(makeVault({ '.settings': '', 'Open/o.md': 'x', ...files }))
const hardLink = (from: string, to: string) => {
    mkdirSync(dirname(to), { recursive: true })
    linkSync(from, to)
}
const deniedIn = async (vault: string, rel: string, channel: 'chat' | 'daemon' = 'chat') => isDeniedPath(await buildDenyPaths(vault, channel), rel)

describe('a second name of a hidden note', () => {
    test('is hidden in a visible folder, with what goes along with it, and a check of the file alone tells that it has one', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', 'Chat/c.md': 'x', 'Private/p.png': 'x', 'Open/p.png.md': 'x' })
        hardLink(join(vault, 'Private/s.md'), join(vault, 'Open/s.md'))
        hardLink(join(vault, 'Chat/c.md'), join(vault, 'Open/c.md'))
        hardLink(join(vault, 'Private/p.png'), join(vault, 'Open/p.png'))
        for (const rel of ['Open/s.md', 'Open/p.png', 'Open/p.png.md']) expect(await deniedIn(vault, rel), rel).toBe(true)
        expect(await deniedIn(vault, 'Open/o.md')).toBe(false)
        expect(await deniedIn(vault, 'Open/c.md')).toBe(false)
        expect(await deniedIn(vault, 'Open/c.md', 'daemon')).toBe(true)
        expect(hasSecondName(join(vault, 'Open/s.md'))).toBe(true)
        expect(hasSecondName(join(vault, 'Open/o.md'))).toBe(false)
    })

    test('hides a file named like it too', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/s.draw': 'x', 'Open/s.draw.png': 'x' })
        hardLink(join(vault, 'Private/s.draw'), join(vault, 'Open/s.draw'))
        for (const rel of ['Open/s.draw', 'Open/s.draw.png']) expect(await deniedIn(vault, rel), rel).toBe(true)
    })

    test('stays visible when the note shows itself, or when only a link in the hidden folder leads to it', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/a.md': '---\nvisibility: all\n---\nx', 'Open/b.md': 'x' })
        hardLink(join(vault, 'Private/a.md'), join(vault, 'Open/a.md'))
        hardLink(join(vault, 'Open/b.md'), join(vault, 'Open/b2.md'))
        symlinkSync('../Open/b.md', join(vault, 'Private/b.md'))
        for (const rel of ['Open/a.md', 'Open/b.md', 'Open/b2.md']) expect(await deniedIn(vault, rel), rel).toBe(false)
    })

    test('is hidden when the first is in the trash, or in a folder outside that a hidden link leads to', async () => {
        const away = realpathSync(tempDir('away-'))
        writeFileSync(join(away, 'x.md'), 'x')
        const vault = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', '.trash/1700000000000-t.md': 'x' })
        symlinkSync(away, join(vault, 'Private/away'))
        hardLink(join(away, 'x.md'), join(vault, 'Open/x.md'))
        hardLink(join(vault, '.trash/1700000000000-t.md'), join(vault, 'Open/t.md'))
        for (const rel of ['Open/x.md', 'Open/t.md']) expect(await deniedIn(vault, rel), rel).toBe(true)
    })

    test('is hidden when another vault hides the first, by the level that asks, and once that changes', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', 'Chat/c.md': 'x', 'Open/k.md': 'x' })
        const vault = vaultWith()
        register(vault, other)
        for (const [from, to] of [['Private/s.md', 'Open/s.md'], ['Chat/c.md', 'Open/c.md'], ['Open/k.md', 'Open/k.md']] as const) hardLink(join(other, from), join(vault, to))
        const denied = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(denied, 'Open/s.md')).toBe(true)
        expect(isDeniedPath(denied, 'Open/c.md')).toBe(false)
        expect(isDeniedPath(denied, 'Open/k.md')).toBe(false)
        expect(await deniedIn(vault, 'Open/c.md', 'daemon')).toBe(true)
        expect(await changedElsewhere(denied)).toBe(false)
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Open: hidden\n')
        expect(await changedElsewhere(denied)).toBe(true)
        expect(await deniedIn(vault, 'Open/k.md')).toBe(true)
        writeFileSync(join(other, '.settings'), 'folderVisibility: [\n')
        expect(await deniedIn(vault, 'Open/k.md')).toBe(true)
    })

    test('is hidden when another vault hides the first for any reason, and a name outside every vault hides nothing', async () => {
        const other = vaultWith({ 'Open/own.md': '---\nvisibility: hidden\n---\nx', 'Open/own.png': 'x', '.trash/1700000000000-t.md': 'x' })
        const vault = vaultWith()
        register(vault, other)
        for (const [from, to] of [['Open/own.png', 'Open/a.png'], ['.trash/1700000000000-t.md', 'Open/t.md']] as const) hardLink(join(other, from), join(vault, to))
        hardLink(join(vault, 'Open/o.md'), join(tempDir('backup-'), 'o.md'))
        for (const rel of ['Open/a.png', 'Open/t.md']) expect(await deniedIn(vault, rel), rel).toBe(true)
        expect(await deniedIn(vault, 'Open/o.md')).toBe(false)
    })

    for (const isChat of [false, true])
        test(`is hidden once a note made later, or edited, hides the first in another vault${isChat ? ', in an open chat' : ''}`, async () => {
            const other = vaultWith({ 'Open/a.pdf': 'x', 'Open/b.pdf': 'x', 'Open/b.md': 'x' })
            const vault = vaultWith()
            register(vault, other)
            for (const name of ['a.pdf', 'b.pdf']) hardLink(join(other, 'Open', name), join(vault, 'Open', name))
            const list = async () => {
                const own = await buildDenyPaths(vault, 'chat')
                return isChat ? withOtherVaults(own, vault, 'chat') : own
            }
            const denied = await list()
            expect(denied).toEqual([])
            writeFileSync(join(other, 'Open/other.md'), 'x')
            expect(await changedElsewhere(denied)).toBe(false)
            writeFileSync(join(other, 'Open/a.md'), HIDDEN)
            expect(await changedElsewhere(denied)).toBe(true)
            const next = await list()
            expect(isDeniedPath(next, 'Open/a.pdf')).toBe(true)
            expect(isDeniedPath(next, 'Open/b.pdf')).toBe(false)
            expect(await changedElsewhere(next)).toBe(false)
            writeFileSync(join(other, 'Open/b.md'), HIDDEN)
            expect(await changedElsewhere(next)).toBe(true)
            const last = await list()
            expect(isDeniedPath(last, 'Open/b.pdf')).toBe(true)
            // and shown again
            writeFileSync(join(other, 'Open/a.md'), 'x')
            expect(await changedElsewhere(last)).toBe(true)
            expect(isDeniedPath(await list(), 'Open/a.pdf')).toBe(false)
        })

    test('is not recalled from the memory graph', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', '.daemon/memory/open.md': 'x', '.daemon/memory/twice.md': 'x' })
        hardLink(join(vault, 'Private/s.md'), join(vault, '.daemon/memory/s.md'))
        hardLink(join(vault, '.daemon/memory/twice.md'), join(vault, '.daemon/memory/again.md'))
        const names = (await loadShownNotes(join(vault, '.daemon/memory'), 'chat')).map(n => n.name)
        expect(names.sort()).toEqual(['again', 'open', 'twice'])
    })

    test('keeps its links when an agent moves the note they name', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'see [[a]]' })
        const vault = vaultWith({ 'a.md': 'x', 'b.md': 'see [[a]]' })
        register(vault, other)
        hardLink(join(other, 'Private/s.md'), join(vault, 'Open/s.md'))
        const denied = await buildDenyPaths(vault, 'chat')
        const fa = await getFileAccess()
        const { renameSync } = await import('node:fs')
        await moveWithLinks(vault, 'a.md', 'z.md', async () => renameSync(join(vault, 'a.md'), join(vault, 'z.md')), { skip: path => isDeniedPath(denied, path) })
        expect(readFileSync(join(vault, 'b.md'), 'utf8')).toBe('see [[z]]')
        expect(readFileSync(join(other, 'Private/s.md'), 'utf8')).toBe('see [[a]]')
        expect(await fa.readNote(vault, 'Open/s.md')).toBe('see [[a]]')
    })
})

describe('a hidden note saved in another encoding', () => {
    const text = '---\r\ntitle: é\r\nvisibility: hidden\r\n---\r\nx'
    const le = (s: string) => Buffer.from(s, 'utf16le')
    const be = (s: string) => Buffer.from(s, 'utf16le').swap16()
    const saved: Record<string, (s: string) => Buffer> = {
        'utf-16 little': s => le(`\ufeff${s}`),
        'utf-16 big': s => be(`\ufeff${s}`),
        'utf-16 little without a mark': le,
        'utf-16 big without a mark': be,
        'utf-8 with a mark': s => Buffer.from(`\ufeff${s}`),
    }
    for (const [name, bytesOf] of Object.entries(saved))
        test(`${name} is read`, async () => {
            const long = text.replace('title', `more: ${'y'.repeat(900)}\r\ntitle`)
            for (const t of [text, long]) {
                const vault = vaultWith()
                writeFileSync(join(vault, 'n.md'), bytesOf(t))
                writeFileSync(join(vault, 'b.base.jsonl'), bytesOf('{"type":"base","visibility":"hidden"}\n'))
                writeFileSync(join(vault, 'v.md'), bytesOf(t.replace('hidden', 'all')))
                const denied = await buildDenyPaths(vault, 'chat')
                expect(['n.md', 'b.base.jsonl', 'v.md'].map(p => isDeniedPath(denied, p))).toEqual([true, true, false])
                expect(await visibilityOfBytes('n.md', bytesOf(t))).toBe('hidden')
                expect(frontmatterVisibility(bytesOf(t).toString('utf8'))).toBe('hidden')
            }
        })
})

describe('a path in another vault, named with no link', () => {
    const two = (own: Record<string, string> = {}) => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', 'Private/all.md': '---\nvisibility: all\n---\nx', 'own.md': '---\nvisibility: hidden\n---\nx', 'Open/k.md': 'x', 'Chat/c.md': 'x' })
        const vault = vaultWith(own)
        register(vault, other)
        return { other, vault }
    }

    test('is closed to the file tools of a session, and the vault counts as hiding nothing still', async () => {
        const { other, vault } = two()
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        expect(hidesAnything(denied)).toBe(false)
        expect(denied).toEqual([])
        for (const p of ['Private/s.md', 'own.md']) {
            expect(isDeniedPath(denied, join(other, p)), p).toBe(true)
            expect(isDeniedPath(denied, `../${other.split('/').at(-1)}/${p}`), p).toBe(true)
            expect(buildAgentDeny(denied, 'linux')).toContain(`Read(/${join(other, p)})`)
        }
        for (const p of ['Private/all.md', 'Open/k.md', 'Chat/c.md']) expect(isDeniedPath(denied, join(other, p)), p).toBe(false)
        for (const p of ['Private/s.md', 'own.md', 'Open/o.md']) expect(isDeniedPath(denied, p), p).toBe(false)
        const rules = claudeRules(denied, vault, { platform: 'darwin', repeats: () => true })
        expect(rules).toMatchObject({ denyRead: [], denyWrite: [], readOnlyShell: false })
        expect(await changedElsewhere(denied)).toBe(false)
        writeFileSync(join(other, '.settings'), `${RULES}  Open: hidden\n`)
        expect(await changedElsewhere(denied)).toBe(true)
        const daemon = await withOtherVaults(await buildDenyPaths(vault, 'daemon'), vault, 'daemon')
        expect(isDeniedPath(daemon, join(other, 'Chat/c.md'))).toBe(true)
    })

    test('is closed to the shell too, with its history, when the vault hides something itself', async () => {
        const { other, vault } = two({ '.settings': RULES, 'Private/mine.md': 'x' })
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        const shut = sandboxDenyRead(denied, vault)
        for (const p of ['Private/s.md', 'own.md', '.git']) expect(shut).toContain(join(other, p))
        expect(shut).toContain(join(vault, 'Private/mine.md'))
        expect(denied.every(e => e.abs.startsWith(vault))).toBe(true)
    })

    test('a search that names a hidden place there is refused, and one of a folder around it only by a Claude Code that would show it', async () => {
        const { other, vault } = two()
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        const hook = guardSearches(denied, { vaultRoot: vault }).PreToolUse![0]!.hooks[0]!
        const ask = async (path?: string) => JSON.stringify(await hook({ tool_input: { path } } as never, undefined, {} as never)).includes('deny')
        expect(await Promise.all([other, dirname(other), join(other, 'Private')].map(ask))).toEqual([true, true, true])
        expect(await Promise.all([undefined, '.', vault, join(other, 'Open')].map(ask))).toEqual([false, false, false, false])
        const call = async (tool_name: string, tool_input: object, cwd: string) => JSON.stringify(await hook({ tool_name, tool_input, cwd } as never, undefined, {} as never)).includes('deny')
        expect(await call('Grep', { pattern: 'x' }, other)).toBe(true)
        expect(await call('Grep', { pattern: 'x', path: `  ${other}/Private ` }, vault)).toBe(true)
        expect(await call('Grep', { pattern: 'x', path: relative(vault, other) }, vault)).toBe(true)
        expect(await call('Grep', { pattern: 'x', path: '~' + '/..'.repeat(20) }, vault)).toBe(true)
        for (const pattern of [`${other}/**/*.md`, `${other}/Private/s.md`, `../${basename(other)}/*`, 'a*/../../**', `{${other},b}/*`]) expect(await call('Glob', { pattern }, vault), pattern).toBe(true)
        for (const pattern of ['**/*.md', `${other}/Open/*`, 'Open/o.md']) expect(await call('Glob', { pattern }, vault), pattern).toBe(false)

        // one that leaves out each file with a rule searches all around it
        const skips = guardSearches(denied, { vaultRoot: vault, skipsHidden: true }).PreToolUse![0]!.hooks[0]!
        const isRefused = async (tool_name: string, tool_input: object) => JSON.stringify(await skips({ tool_name, tool_input, cwd: vault } as never, undefined, {} as never)).includes('deny')
        expect(await Promise.all([other, dirname(other), join(other, 'Open')].map(path => isRefused('Grep', { pattern: 'x', path })))).toEqual([false, false, false])
        for (const path of ['Private/s.md', 'own.md']) expect(await isRefused('Grep', { pattern: 'x', path: join(other, path) }), path).toBe(true)
        expect(await isRefused('Glob', { pattern: `${other}/**/*.md` })).toBe(false)
    })

    test('many hidden notes there take few rules, and rules saved by half close no running chat', async () => {
        const { other, vault } = two()
        const many = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`Loose/n${i}.md`, '---\nvisibility: hidden\n---\nx']))
        mkdirSync(join(other, 'Loose'))
        for (const [rel, text] of Object.entries(many)) writeFileSync(join(other, rel), text)
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        expect(JSON.stringify(buildAgentDeny(denied, 'linux')).length).toBeLessThan(64 * 1024)
        expect(isDeniedPath(denied, join(other, 'Loose/n7.md'))).toBe(true)
        expect(isDeniedPath(denied, 'Open/o.md')).toBe(false)
        writeFileSync(join(other, '.settings'), 'folderVisibility: [\n')
        expect(await changedElsewhere(denied)).toBe(false)
        writeFileSync(listFile(), '[')
        expect(await changedElsewhere(denied)).toBe(false)
    })

    const loose = (top: string, n: number, text = HIDDEN) => {
        mkdirSync(top, { recursive: true })
        for (let i = 0; i < n; i++) writeFileSync(join(top, `n${i}.md`), text)
    }
    const sizeOf = (denied: Parameters<typeof buildAgentDeny>[0]) => JSON.stringify(buildAgentDeny(denied, 'linux')).length

    test('many there stay closed by the path of a link to that vault, and beside rules of this one', async () => {
        const other = vaultWith()
        const way = join(tempDir('way-'), 'v')
        symlinkSync(other, way)
        loose(join(other, 'Loose'), 400)
        for (const rules of ['', RULES]) {
            const vault = vaultWith({ '.settings': rules, 'Private/s.md': 'x' })
            register(vault, way)
            const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
            for (const top of [other, way]) expect(isDeniedPath(denied, join(top, 'Loose/n9.md')), top).toBe(true)
            expect(isDeniedPath(denied, join(other, 'Open/o.md'))).toBe(false)
            expect(sizeOf(denied)).toBeLessThan(64 * 1024)
        }
    })

    for (const [what, rules] of [['nothing', ''], ['something', RULES]] as const)
        test(`more there than the rules hold are each refused by the check, and the notes beside them open, in a vault that hides ${what}`, async () => {
            const other = vaultWith()
            loose(join(other, 'Loose'), 900)
            writeFileSync(join(other, 'Loose/open.md'), 'x')
            writeFileSync(join(other, 'Loose/with space#1.md'), '---\nvisibility: hidden\n---\nx')
            if (process.platform !== 'win32') writeFileSync(join(other, 'Loose/b\\s.md'), '---\nvisibility: hidden\n---\nx')
            const vault = vaultWith({ '.settings': rules, 'Private/mine.md': 'x' })
            register(vault, other)
            const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
            expect(sizeOf(denied)).toBeLessThan(80 * 1024)
            // a link made since leads there as well
            symlinkSync(join(other, 'Loose'), join(vault, 'Open/way'))
            const own = { vaultRoot: vault, skipsHidden: true }
            const hooks = rules ? guardWrites({ ...writeReach(vault, denied), skipsHidden: true }) : guardSearches(denied, own)
            const isRefused = async (tool_name: string, tool_input: object) => JSON.stringify(await hooks.PreToolUse![0]!.hooks[0]!({ tool_name, tool_input, cwd: vault } as never, undefined, {} as never)).includes('deny')
            for (let i = 0; i < 900; i += 100) expect(await isRefused('Read', { file_path: join(other, `Loose/n${i}.md`) }), `${i}`).toBe(true)
            for (const file_path of ['Open/way/n899.md', `../${basename(other)}/Loose/n899.md`]) expect(await isRefused('Read', { file_path }), file_path).toBe(true)
            expect(await isRefused('Edit', { file_path: join(other, 'Loose/n899.md') })).toBe(true)
            expect(await isRefused('NotebookEdit', { notebook_path: join(other, 'Loose/n899.md') })).toBe(true)
            expect(await isRefused('Read', { file_path: join(other, 'Loose/open.md') })).toBe(false)
            // a search shows whatever has no rule
            expect(await isRefused('Grep', { pattern: 'x', path: join(other, 'Loose') })).toBe(true)
            expect(await isRefused('Grep', { pattern: 'x', path: join(other, 'Open') })).toBe(false)
            const send = async (prompt: string) => JSON.stringify(await hooks.UserPromptSubmit!.at(-1)!.hooks[0]!({ prompt, cwd: vault } as never, undefined, {} as never)).includes('block')
            for (const prompt of [`read @${other}/Loose/n899.md.`, `@"${other}/Loose/n899.md" please`, '@Open/way/n899.md#L1', `(@${other}/Loose/n899.md)…`, `@${other}/Loose/with\\ space#1.md`, '@Open/way/with\\ space#1.md#L2-4', `@"${other}/Loose/with space#1.md#L3"`, '@Open/way/b\\s.md']) expect(await send(prompt), prompt).toBe(true)
            const started = performance.now()
            expect(await send(`mail ${Array.from({ length: 20_000 }, (_, i) => `u${i}@x${i}.de`).join(' ')}`)).toBe(false)
            expect(performance.now() - started).toBeLessThan(5000)
            for (const prompt of [`read @${other}/Loose/open.md`, 'mail a@b.de', `${other}/Loose/n899.md`]) expect(await send(prompt), prompt).toBe(false)
        })

    test('a folder that is missing gets no rule against writing, and the home folder is never closed', async () => {
        const other = vaultWith({ '.settings': 'folderVisibility:\n  Later: hidden\n' })
        const home = realpathSync(homedir())
        const vault = vaultWith()
        register(vault, other)
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        const rules = buildAgentDeny(denied, 'linux')
        expect(rules.some(r => r.startsWith('Read(') && r.includes('/Later'))).toBe(true)
        expect(rules.some(r => r.startsWith('Edit(') && r.includes('/Later'))).toBe(false)
        expect(isDeniedPath(denied, join(home, 'x.md'))).toBe(false)
    })

    test('many there close no folder outside that vault for one file in it, and no note that shares no folder with them', async () => {
        const away = realpathSync(tempDir('away-'))
        mkdirSync(join(away, 'deep/down'), { recursive: true })
        for (const name of ['letter.md', 'other.md']) writeFileSync(join(away, 'deep/down', name), 'x')
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', 'Few/a.md': HIDDEN, 'Few/open.md': 'x' })
        symlinkSync(join(away, 'deep/down/letter.md'), join(other, 'Private/letter.md'))
        loose(join(other, 'Loose'), 210)
        const vault = vaultWith()
        register(vault, other)
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        // two outside that share a folder stay named by themselves while the vault still has folders to close
        writeFileSync(join(away, 'deep/down/two.md'), 'x')
        symlinkSync(join(away, 'deep/down/two.md'), join(other, 'Private/two.md'))
        for (let i = 0; i < 220; i++) loose(join(other, `J/d${i}`), 1)
        const spread = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        for (const [path, is] of [[join(other, 'J/d7/n0.md'), true], [join(away, 'deep/down/two.md'), true], [join(away, 'deep/down/other.md'), false]] as const) expect(isDeniedPath(spread, path), path).toBe(is)
        for (const [path, is] of [[join(away, 'deep/down/letter.md'), true], [join(away, 'deep/down/other.md'), false], [join(other, 'Few/a.md'), true], [join(other, 'Few/open.md'), false], [join(other, 'Loose/n3.md'), true]] as const)
            expect(isDeniedPath(denied, path), path).toBe(is)
    })

    test('many in a vault around this one close the hidden places alone, however many there are', async () => {
        const outer = vaultWith({ 'Sub/mine/.settings': '', 'Sub/mine/n.md': 'x' })
        const vault = join(outer, 'Sub/mine')
        register(vault, outer)
        loose(join(outer, 'Seen'), 300, 'x')
        loose(join(outer, 'Loose'), 300)
        loose(outer, 100)
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        for (const [rel, is] of [['n9.md', true], ['Loose/n9.md', true], ['Seen/n9.md', false], ['Sub/mine/n.md', false]] as const) expect(isDeniedPath(denied, join(outer, rel)), rel).toBe(is)
        expect(sizeOf(denied)).toBeLessThan(64 * 1024)
        loose(outer, 700)
        for (let i = 0; i < 400; i++) writeFileSync(join(outer, `réunion-${i}.md`), HIDDEN)
        const more = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        for (const [rel, is] of [['n699.md', true], ['Loose/n299.md', true], ['réunion-399.md', true], ['Seen/n9.md', false], ['Open/o.md', false]] as const) expect(isDeniedPath(more, join(outer, rel)), rel).toBe(is)
        expect(sizeOf(more)).toBeLessThan(64 * 1024)
    })

    test('a vault inside the one a command or a session works in keeps what it hides', async () => {
        const holder = vaultWith({ 'In/.settings': RULES, 'In/Private/s.md': 'x', 'In/Open/own.md': '---\nvisibility: hidden\n---\nx', 'In/Open/o.md': 'x', 'In/.trash/1700000000000-t.md': 'x' })
        register(join(holder, 'In'))
        const denied = await withOtherVaults(await buildDenyPaths(holder, 'chat'), holder, 'chat')
        for (const rel of ['In/Private/s.md', 'In/Open/own.md', 'In/.trash/1700000000000-t.md']) {
            expect(isDeniedPath(denied, rel), rel).toBe(true)
            expect((await gateCliArgs(['read', rel, '--vault', holder], { BISMUTH_VAULT: holder, BISMUTH_MCP_CHANNEL: 'chat' })).allowed, rel).toBe(false)
        }
        expect(isDeniedPath(denied, 'In/Open/o.md')).toBe(false)
        expect(isInInnerVault(holder, 'In/Open/o.md')).toBe(true)
        expect(isInInnerVault(holder, 'Open/o.md')).toBe(false)
        expect((await gateCliArgs(['read', 'In/Open/o.md', '--vault', holder], { BISMUTH_VAULT: holder, BISMUTH_MCP_CHANNEL: 'chat' })).allowed).toBe(true)
        register(join(holder, 'In'), vaultWith({ '.settings': 'folderVisibility: [\n' }))
        expect(await deniedIn(holder, 'In/Open/o.md')).toBe(false)
        expect(await deniedIn(holder, 'In/Private/s.md')).toBe(true)
        register(join(holder, 'In'))
        writeFileSync(join(holder, 'In/.settings'), 'folderVisibility:\n  Later: hidden\n')
        const missing = await withOtherVaults(await buildDenyPaths(holder, 'chat'), holder, 'chat')
        expect(isDeniedPath(missing, 'In/Later/x.md')).toBe(true)
        writeFileSync(listFile(), '[')
        const blind = await buildDenyPaths(holder, 'chat')
        expect(isDeniedPath(blind, 'In/Open/o.md')).toBe(true)
        expect(isDeniedPath(blind, 'Open/o.md')).toBe(false)
    })

    test('a vault around this one closes nothing of it, and one that cannot be read is closed whole', async () => {
        const outer = vaultWith({ '.settings': 'folderVisibility:\n  Sub: hidden\n', 'Sub/beside.md': 'x', 'Sub/mine/.settings': '', 'Sub/mine/n.md': 'x' })
        const vault = join(outer, 'Sub/mine')
        register(vault, outer)
        const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        expect(isDeniedPath(denied, 'n.md')).toBe(false)
        expect(isDeniedPath(denied, join(vault, 'n.md'))).toBe(false)
        expect(isDeniedPath(denied, join(outer, 'Sub/beside.md'))).toBe(true)
        expect(isDeniedPath(denied, join(outer, 'Open/o.md'))).toBe(false)
        writeFileSync(join(outer, '.settings'), 'folderVisibility: [\n')
        const blind = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        expect(isDeniedPath(blind, 'n.md')).toBe(false)
        expect(isDeniedPath(blind, join(outer, 'Open/o.md'))).toBe(true)
        writeFileSync(listFile(), '[')
        await expect(withOtherVaults([], vault, 'chat')).rejects.toThrow('cannot read the list of the vaults')
    })

    test('a note there that hides itself, or shows itself again, counts in an open session', async () => {
        const { other, vault } = two()
        const list = async () => withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        const denied = await list()
        expect(await changedElsewhere(denied)).toBe(false)
        writeFileSync(join(other, 'Open/new.md'), 'x')
        expect(await changedElsewhere(denied)).toBe(false)
        writeFileSync(join(other, 'Open/k.md'), HIDDEN)
        expect(await changedElsewhere(denied)).toBe(true)
        const next = await list()
        expect(isDeniedPath(next, join(other, 'Open/k.md'))).toBe(true)
        expect(await changedElsewhere(next)).toBe(false)
        writeFileSync(join(other, 'Open/k.md'), 'x')
        expect(await changedElsewhere(next)).toBe(true)
        const last = await list()
        rmSync(join(other, 'own.md'))
        expect(await changedElsewhere(last)).toBe(false)
    })

    for (const [what, files] of Object.entries<Record<string, string>>({ 'hides nothing': {}, 'hides something': { '.settings': RULES, 'Private/mine.md': 'x' } }))
        test(`its settings are not a file tool's to change, from a vault that ${what}`, async () => {
            const { other, vault } = two(files)
            const denied = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
            const hook = guardOthersSettings(denied).PreToolUse!.at(-1)!.hooks[0]!
            const isRefused = async (path: string, tool_name = 'Write', key = 'file_path') =>
                JSON.stringify(await hook({ tool_name, tool_input: { [key]: path }, cwd: vault, permission_mode: 'bypassPermissions' } as never, undefined, {} as never)).includes('"deny"')
            symlinkSync(join(other, '.settings'), join(vault, 'Open/way'))
            symlinkSync(other, join(vault, 'Open/there'))
            linkSync(join(other, '.settings'), join(vault, 'Open/twice'))
            const theirs = [join(other, '.settings'), join(other, 'settings.yaml'), `../${basename(other)}/.settings`, join(other, 'Open/../.settings'), 'Open/way', 'Open/there/.settings', 'Open/twice']
            for (const p of theirs) expect(await isRefused(p), p).toBe(true)
            expect(await isRefused(join(other, '.settings'), 'Edit')).toBe(true)
            expect(await isRefused(join(other, '.settings'), 'NotebookEdit', 'notebook_path')).toBe(true)
            for (const p of ['.settings', join(vault, '.daemon/processes/p.md'), join(other, 'Open/k.md'), 'Open/new.md']) expect(await isRefused(p), p).toBe(false)
            expect(await isRefused(join(other, '.settings'), 'Read')).toBe(false)
            // a rule would refuse every change
            for (const platform of ['linux', 'darwin'] as const) expect(buildAgentDeny(denied, platform).some(r => r.startsWith('Edit(') && r.endsWith('/.settings)'))).toBe(false)
            expect(buildAgentDeny(denied, 'linux')).not.toContain(`Read(/${join(other, '.settings')})`)
            if (what === 'hides something') expect(sandboxDenyWrite(denied, vault, 'linux')).toContain(join(other, '.settings'))
        })

    test('a vault that keeps nothing from agents has settings like any file, and one with a folder for chats alone has not', async () => {
        const other = vaultWith()
        const vault = vaultWith()
        register(vault, other)
        const hooks = async () => guardOthersSettings(await withOtherVaults([], vault, 'chat')).PreToolUse
        expect(await hooks()).toBeUndefined()
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Chat: chat-only\n')
        expect(await hooks()).toHaveLength(1)
    })

    test('a long text that starts like a path is no file', async () => {
        const { vault } = two()
        for (const text of [`/${'word '.repeat(80)}`, `../${'word '.repeat(80)}`]) expect(await gateCliArgs(['task', 'add', text], { BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: 'chat' }), text).toMatchObject({ allowed: true })
    })

    test('is refused to a command by a second name outside every vault, whichever vault hides it', async () => {
        const { other, vault } = two({ '.settings': RULES, 'Private/mine.md': 'x' })
        const out = tempDir('out-')
        const runs = process.env.BISMUTH_RUN_DIR
        process.env.BISMUTH_RUN_DIR = tempDir('runs-') // each vault with a core running is walked as well
        const env = { BISMUTH_VAULT: vault, BISMUTH_MCP_CHANNEL: 'chat' }
        const isAllowed = async (...args: string[]) => (await gateCliArgs(args, env)).allowed
        const names = { 'theirs.md': [other, 'Private/s.md'], 'own.md': [other, 'own.md'], 'mine.md': [vault, 'Private/mine.md'], 'open.md': [other, 'Open/k.md'] }
        for (const [name, [root, rel]] of Object.entries(names)) hardLink(join(root!, rel!), join(out, name))
        writeFileSync(join(out, 'once.md'), 'x')
        for (const name of ['theirs.md', 'own.md', 'mine.md', 'mine']) {
            expect(await isAllowed('render', join(out, name)), name).toBe(false)
            expect(await isAllowed('plot', 'check', join(out, name)), name).toBe(false)
        }
        for (const name of ['open.md', 'once.md']) expect(await isAllowed('render', join(out, name)), name).toBe(true)
        // the shell that cannot look at them is told their numbers
        process.env[OTHERS_SHUT] = ['1', ...secondNamesOfOthers(await withOtherVaults(await buildDenyPaths(vaultWith({}), 'chat'), vaultWith({}), 'chat'))].join(' ')
        try {
            for (const name of ['theirs.md', 'own.md']) expect(await isAllowed('render', join(out, name)), name).toBe(false)
            for (const name of ['open.md', 'once.md']) expect(await isAllowed('render', join(out, name)), name).toBe(true)
        } finally {
            delete process.env[OTHERS_SHUT]
            if (runs === undefined) delete process.env.BISMUTH_RUN_DIR
            else process.env.BISMUTH_RUN_DIR = runs
        }
    })

    for (const [what, files] of Object.entries<Record<string, string>>({ 'hides nothing': {}, 'hides something': { '.settings': RULES, 'Private/mine.md': 'x' } }))
        test(`is refused to the tools of a session by a second name outside every vault, from one that ${what}`, async () => {
            const { other, vault } = two(files)
            const out = realpathSync(tempDir('out-'))
            const far = realpathSync(tempDir('far-'))
            hardLink(join(other, 'Private/s.md'), join(out, 'theirs name.md'))
            hardLink(join(other, 'Open/k.md'), join(out, 'open.md'))
            const odd = join(out, 'box [a] {b,c}')
            mkdirSync(odd)
            hardLink(join(other, 'Private/s.md'), join(odd, 'lit[1].md'))
            hardLink(join(other, 'Private/s.md'), join(out, 'the "big" $5.md'))
            mkdirSync(join(vault, '.git'), { recursive: true })
            hardLink(join(other, 'Private/s.md'), join(vault, '.git/twice'))
            if ('Private/mine.md' in files) hardLink(join(vault, 'Private/mine.md'), join(out, 'mine.md'))
            writeFileSync(join(out, 'once.md'), 'x')
            writeFileSync(join(far, 'x.md'), 'x')
            const entries = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
            const own = { vaultRoot: vault, skipsHidden: true }
            const hooks = 'Private/mine.md' in files ? guardWrites({ ...writeReach(vault, entries), skipsHidden: true }) : guardSearches(entries, own)
            const isRefused = async (tool_name: string, tool_input: object, cwd = vault) => {
                const said = await Promise.all(hooks.PreToolUse!.filter(m => !m.matcher || new RegExp(`^(${m.matcher})$`).test(tool_name)).flatMap(m => m.hooks).map(h => h({ tool_name, tool_input, cwd } as never, undefined, {} as never)))
                return JSON.stringify(said).includes('"deny"')
            }
            expect(await isRefused('Read', { file_path: join(out, 'theirs name.md') })).toBe(true)
            expect(await isRefused('Read', { file_path: join(out, 'open.md') })).toBe(false)
            expect(await isRefused('Read', { file_path: join(out, 'once.md') })).toBe(false)
            // a search is refused for the file alone, and runs in the folder around it once it leaves that out
            expect(await isRefused('Grep', { pattern: 'x', path: join(out, 'theirs name.md') })).toBe(true)
            const wide = realpathSync(tempDir('wide-'))
            hardLink(join(other, 'Private/s.md'), join(wide, 'deep/it s.md'))
            writeFileSync(join(wide, 'open.md'), 'x')
            for (const [glob, refused] of [[undefined, true], ['*.md', true], ['!it s.md', false], ['!it?s.md', false], ['*.ts', false]] as const)
                expect(await isRefused('Grep', { pattern: 'x', path: wide, glob }), glob).toBe(refused)
            expect(await isRefused('Glob', { pattern: '**/*.md', path: wide })).toBe(false)
            for (const command of [`grep -rn x ${wide}`, `cd ${wide} && rg x`, `find ${wide} -type f -exec cat {} +`, `find ${wide} | xargs cat`, `grep -R x ${wide} --exclude='it?s.md'; rg x ${wide}`]) expect(await isRefused('Bash', { command }), command).toBe(true)
            for (const command of [`grep -rn x ${wide} --exclude='it?s.md'`, `rg -g '!it?s.md' x ${wide}`, `find ${wide} -type f -not -name 'it?s.md' -exec cat {} +`, `ls -R ${wide}`, `find ${wide} -name '*.md'`, `grep x ${wide}/open.md`, 'grep -r x .', `rg x ${far}`])
                expect(await isRefused('Bash', { command }), command).toBe(false)
            expect(await isRefused('Bash', { command: 'rg x' }, wide)).toBe(true)
            for (const [command, refused] of [[`grep -rn x ${wide} --exclude='it*'`, false], [`grep -rn x ${wide} --include='*.md'`, true], [`rg -g '!it?s.md' -g '*.md' x ${wide}`, true], [`rg -g '*.md' -g '!it?s.md' x ${wide}`, false]] as const)
                expect(await isRefused('Bash', { command }), command).toBe(refused)
            // what a command only takes in, and what another program or another part of it leaves out, says nothing of this file
            for (const command of [`find ${wide} -name node_modules -prune -o -type f -exec cat {} +`, `find ${wide} -not -name 'it?s.md' -o -exec cat {} +`, `find ${wide} -exec cat {} + -not -name 'it?s.md'`, `grep -rn x --exclude=lock.json --include='*.ts' ${wide}`, `find ${wide} -group 0 -exec cat {} +`, `rg --glob-case-insensitive x ${wide}`, `ls --ignore='*.md' ${wide}; grep -r x ${wide}`, `rg -g '!!zzz.md' x ${wide}`])
                expect(await isRefused('Bash', { command }), command).toBe(true)
            // wherever the folder stands: in a pattern, in a text for another shell, or as the one worked in
            for (const command of [`grep -rn x ${wide}/*`, `rg x ${wide}/*`, `find ${wide}/* -type f -exec cat {} +`, `for d in ${wide}/*; do grep -r x "$d"; done`, `bash -c "grep -rn x ${wide}"`, `echo "$(grep -rn x ${wide})"`, `grep -d recurse x ${wide}`, `ls / | xargs grep -r x ${wide}`, `grep -rnC3 x ${wide}`, `echo "$(grep -rnE "(x)" ${wide} | head)"`, `echo "$(grep -rn "a\\|is x" ${wide})"`, `echo "n: $(grep -rn x $(echo ${wide}))"`, `command grep -rn x ${wide}`, `time -v grep -rn x ${wide}`, `stdbuf -oL grep -rn x ${wide}`, `find -L ${wide} -type f -exec cat {} +`, `rg --files ${wide}`, `D=${wide}; rg x $D`, `find ${wide} -type f | while read f; do cat "$f"; done`])
                expect(await isRefused('Bash', { command }), command).toBe(true)
            for (const command of [`ls /; grep -rn x *`, 'cd / && cd - && grep -r x', 'grep -rn sub', 'grep -r x .'])
                expect(await isRefused('Bash', { command }, wide), command).toBe(true)
            // a word that is looked for is no program
            for (const command of [`grep -rn rg ${wide} --exclude='it?s.md'`, `command -v rg; ls ${wide}`, `fd . ${wide} --exclude 'it?s.md' -x cat`, `ls ${wide}; rg -n import`, `find ${wide} -name open.md; bismuth read mine.md`, `cp once.md ${wide}/ && rg -n import`, `echo "$(grep -rn "x y" ${wide} --exclude="it?s.md")"`])
                expect(await isRefused('Bash', { command }), command).toBe(false)
            for (const command of [`find ${far} -type f -exec wc -l {} +`, `rg import ${far} -g *.ts`]) expect(await isRefused('Bash', { command }, wide), command).toBe(false)
            // a very long command is read in no time
            const start = performance.now()
            expect(await isRefused('Bash', { command: `wc -l ${'a.md '.repeat(20_000)}` })).toBe(false)
            expect(performance.now() - start).toBeLessThan(3_000)
            // more of them in one folder are left out together
            const both = realpathSync(tempDir('both-'))
            hardLink(join(other, 'Private/s.md'), join(both, 'a2.md'))
            hardLink(join(other, 'Private/s.md'), join(both, 'b2.md'))
            for (const [glob, refused] of [['!a2.md', true], ['!{a2.md,b2.md}', false], ['!a2.md !b2.md', false], ['!a2.md,!b2.md', false], ['!*2.md', false], ['!*2.md *.md', true], ['{x/a2.md}', true], ['*.{ts,js}', false], ['sub/*.ts', false], ['!!zzz.md', true]] as const)
                expect(await isRefused('Grep', { pattern: 'x', path: both, glob }), glob).toBe(refused)
            expect(await isRefused('Bash', { command: `grep -r x ${both} --exclude='a2.md'` })).toBe(true)
            expect(await isRefused('Bash', { command: `grep -r x ${both} --exclude='a2.md' --exclude=b2.md` })).toBe(false)
            expect(await isRefused('Bash', { command: `find ${both} -not -name a2.md -not -name b2.md -exec cat {} +` })).toBe(false)
            expect(await isRefused('Bash', { command: `cd ${both} && grep -r x --exclude=b2.md . && cat a2.md` })).toBe(true)
            expect(await isRefused('Bash', { command: `cd ${both}; find . -maxdepth 0; cat -- -not -name a2.md` })).toBe(true)
            // once found, the file is closed by its name in what a session starts with
            const closed = 'Private/mine.md' in files ? sandboxDenyRead(entries, vault) : shutPlacesOfOthers(entries)
            expect(closed).toContain(join(wide, 'deep/it s.md'))
            expect(closed).not.toContain(wide)
            expect(await isRefused('Grep', { pattern: 'x', path: vault })).toBe(false)
            expect(await isRefused('Glob', { pattern: '**/*.md' })).toBe(false)
            expect(await isRefused('Bash', { command: 'cat */*.md' })).toBe(false)
            expect(await isRefused('Grep', { pattern: 'x', path: far })).toBe(false)
            const named = [`cat "${out}/theirs name.md"`, `cat ${out}/theirs\\ name.md`, `cat ${out}/*`, `cd ${out} && head -1 'theirs name.md'`, `cd ${out}; cat t*`, `dd if="${out}/theirs name.md"`, `cat ${out}/{open,theirs\\ name}.md`, `cat ${dirname(out)}/*/theirs?name.md`]
            for (const command of [`cd "${odd}" && cat 'lit[1].md'`, `cat "${odd}"/lit[1].md`, `cat "${odd}"/l*`]) expect(await isRefused('Bash', { command }), command).toBe(true)
            expect(await isRefused('Bash', { command: 'cat l*' }, odd)).toBe(true)
            expect(await isRefused('Bash', { command: `cat "${out}/the \\"big\\" \\$5.md"` })).toBe(true)
            expect(await isRefused('Read', { file_path: '.git/twice' })).toBe(true)
            for (const command of named) expect(await isRefused('Bash', { command }), command).toBe(true)
            for (const command of [`cat ${out}/open.md ${out}/once.md`, `ls ${far}/*`, 'echo theirs name.md', `cat ${out}/o*`, `cat "${out}/*"`]) expect(await isRefused('Bash', { command }), command).toBe(false)
            // neither a pattern for the whole disk nor a quote with no end holds the session up
            const from = performance.now()
            await isRefused('Bash', { command: 'ls /*/*/*/*/*/*/*' })
            const json = JSON.stringify(Array.from({ length: 2_000 }, (_, i) => ({ id: i, tags: ['a', 'b'], at: { x: 1, y: 2 } })))
            for (const command of [`curl -d '${json}' x`, `cat > data.json <<'EOF'\n${json}\nEOF`, `echo {${','.repeat(100_000)}`, `echo {${'{a,b}'.repeat(500)}`]) await isRefused('Bash', { command })
            await isRefused('Bash', { command: `echo "${'\\a'.repeat(5_000)}` })
            // far more than a slow disk takes, and far less than a look with no end
            expect(performance.now() - from).toBeLessThan(60_000)
            if ('Private/mine.md' in files) expect(await isRefused('Read', { file_path: join(out, 'mine.md') })).toBe(true)
            const ask = hooks.UserPromptSubmit!.at(-1)!.hooks[0]!
            const isStopped = async (prompt: string) => JSON.stringify(await ask({ prompt, cwd: vault } as never, undefined, {} as never)).includes('block')
            expect(await isStopped(`see @"${out}/theirs name.md"`)).toBe(true)
            expect(await isStopped(`see @${out}/open.md`)).toBe(false)
            expect(secondNamesOfOthers(entries)).toHaveLength(1)
        }, 90_000)

    test('a session in a folder that another vault hides opens its own notes with two names, and a package shared by two projects is no note', async () => {
        const outer = vaultWith({ '.settings': 'folderVisibility:\n  Work: hidden\n  Code: hidden\n', 'Work/.settings': '', 'Work/a.md': 'x', 'Code/node_modules/p/i.js': 'x', 'Code/n.md': 'x' })
        const vault = join(outer, 'Work')
        register(vault, outer)
        const project = realpathSync(tempDir('project-'))
        hardLink(join(vault, 'a.md'), join(vault, 'b.md'))
        hardLink(join(outer, 'Code/node_modules/p/i.js'), join(project, 'i.js'))
        hardLink(join(outer, 'Code/n.md'), join(project, 'n.md'))
        const entries = await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat')
        const hook = guardSearches(entries, { vaultRoot: vault, skipsHidden: true }).PreToolUse![0]!.hooks[0]!
        const isRefused = async (file_path: string) => JSON.stringify(await hook({ tool_name: 'Read', tool_input: { file_path }, cwd: vault } as never, undefined, {} as never)).includes('"deny"')
        expect(await isRefused('a.md')).toBe(false)
        expect(await isRefused(join(project, 'i.js'))).toBe(false)
        expect(await isRefused(join(project, 'n.md'))).toBe(true)
        expect(secondNamesOfOthers(entries)).toHaveLength(1)
    })

    test('is refused to a command, as an argument, in one or through a link', async () => {
        const { other, vault } = two()
        const by = join(tempDir('by-'), 'way')
        symlinkSync(join(other, 'Private'), by)
        const env = { BISMUTH_VAULT: vault, BISMUTH_MCP_CHANNEL: 'chat' }
        const isAllowed = async (...args: string[]) => (await gateCliArgs(args, env)).allowed
        const secret = join(other, 'Private/s.md')
        for (const args of [
            ['render', secret],
            ['render', join(other, 'own')],
            ['render', join(by, 's.md')],
            ['render', 'Open/o.md', `--out=${join(other, 'Private/new.pdf')}`],
            ['pdf', 'pages', 'a.pdf', '--order', `1,@${secret}#2`],
            ['read', `../${other.split('/').at(-1)}/own.md`],
            ['render', join(other, '.settings')],
        ])
            expect(await isAllowed(...args), args.join(' ')).toBe(false)
        for (const args of [['render', join(other, 'Open/k.md')], ['render', join(other, 'Chat/c.md')], ['read', 'Private/s.md'], ['search', 'own.md'], ['write', 'n.md', '--body', `see ../x\n${'y'.repeat(9000)}`]])
            expect(await isAllowed(...args), args.join(' ').slice(0, 80)).toBe(true)
        writeFileSync(join(other, '.settings'), 'folderVisibility: [\n')
        expect(await isAllowed('render', join(other, 'Open/k.md'))).toBe(false)
        expect(await isAllowed('read', 'Open/o.md')).toBe(true)
        writeFileSync(listFile(), '[')
        expect(await isAllowed('render', join(other, 'Open/k.md'))).toBe(false)
        expect(await isAllowed('read', 'Open/o.md')).toBe(true)
    })
})

test('the status bar counts nothing hidden for an agent', async () => {
    const vault = vaultWith({
        '.settings': RULES,
        'Private/b.md': '---\ntype: base\nview: table\n---\n| title |\n| --- |\n| one |\n| two |\n',
        'Private/t.md': '#secret\n- [ ] one\n',
        'Open/t.md': '#open\n- [ ] one\n',
    })
    const items = normalizeStatusBar([{ query: { source: 'base', ref: 'Private/b' } }, { query: { source: 'base', ref: 'b' } }, { query: { source: 'notes' } }, { query: { source: 'tasks' } }, { text: '{tags} {tasks.open}' }])
    const texts = async (hidden?: (p: string) => boolean) =>
        (await evaluateStatusBar(items, { root: vault, hidden, countFiles: async () => ({ files: 0, folders: 0, notes: 0 }), run: async () => ({ output: '' }), isTrusted: () => false })).map(s => s.text)
    const all = await texts()
    expect(all.slice(0, 2)).toEqual(['2', '2'])
    expect(all[4]).toBe('2 2')
    const shown = await texts(hiddenBy(await buildDenyPaths(vault, 'chat')))
    expect(shown[0]).toBe('0')
    expect(shown[1]).not.toBe('2')
    expect(Number(shown[2])).toBe(Number(all[2]) - 2)
    expect(shown.slice(3, 5)).toEqual(['1', '1 1'])
})

describe('locks in a .daemon kept elsewhere, while another vault cannot be read', () => {
    afterEach(() => unguardOutsideWrites())
    const linked = () => {
        const other = vaultWith({ '.settings': 'folderVisibility: [\n' })
        const vault = vaultWith({ 'n.md': 'x' })
        register(vault, other)
        const away = realpathSync(tempDir('daemon-away-'))
        symlinkSync(away, join(vault, '.daemon'))
        guardOutsideWrites({ vaults: [vault] })
        return { vault, away }
    }

    test('are taken where locks are kept, and nowhere else', async () => {
        const { vault, away } = linked()
        mkdirSync(join(away, 'locks'))
        expect(await withFileLock(vault, '.daemon/locks/a', async held => held())).toBe(true)
        expect(readdirSync(join(away, 'locks'))).toEqual([])
        await holdNote(vault, 'n.md', async () => {})
        writeFileSync(join(away, 'locks/.DS_Store'), 'x')
        expect(await withFileLock(vault, '.daemon/locks/a', async held => held())).toBe(true)
        await expect(withFileLock(vault, '.daemon/state/a', async () => 1)).rejects.toThrow()
        writeFileSync(join(away, 'locks/note.md'), 'x')
        await expect(withFileLock(vault, '.daemon/locks/a', async () => 1)).rejects.toThrow()
    })
})

describe('the copies of a vault made for its agents', () => {
    const at = (channel: 'chat' | 'daemon', vault: string) => join(copiesFolder(channel, vault), 'copy/n.md')
    const others = async (vault: string, channel: 'chat' | 'daemon') => withOtherVaults(await buildDenyPaths(vault, channel), vault, channel)

    test('are closed to the file tools, the rules and the sandbox of a session of another vault, which keeps its own', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })
        for (const vault of [vaultWith(), vaultWith({ '.settings': RULES, 'Private/own.md': 'x' })]) {
            register(vault, other)
            for (const channel of ['chat', 'daemon'] as const) {
                const entries = await others(vault, channel)
                const denied = sandboxDenyRead(entries, vault)
                const rules = buildAgentDeny(entries)
                for (const theirs of ['chat', 'daemon'] as const) {
                    expect(isDeniedPath(entries, at(theirs, other))).toBe(true)
                    for (const rel of ['', '/copy/n.md']) expect(ruled(rules, 'Read', copiesFolder(theirs, other) + rel)).toBe(true)
                    if (hidesAnything(entries)) expect(denied).toContain(copiesFolder(theirs, other))
                }
                expect(isDeniedPath(entries, at(channel, vault))).toBe(false)
                expect(ruled(rules, 'Read', at(channel, vault))).toBe(false)
                expect(denied).not.toContain(copiesFolder(channel, vault))
                expect(await changedElsewhere(entries)).toBe(false)
            }
        }
    })

    test('of no vault on the list are closed from the next session on, and change nothing for one that runs', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })
        for (const vault of [vaultWith(), vaultWith({ '.settings': RULES, 'Private/own.md': 'x' })]) {
            register(vault, other)
            const file = at('chat', vaultWith())
            const before = await others(vault, 'chat')
            shutPlacesOfOthers(before)
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, 'x')
            expect(await changedElsewhere(before)).toBe(false)
            const after = await others(vault, 'chat')
            expect([isDeniedPath(before, file), isDeniedPath(after, file)]).toEqual([false, true])
            for (const shut of [shutPlacesOfOthers(after), foldedOfOthers(after)]) expect(shut).toContain(dirname(dirname(file)))
            rmSync(dirname(dirname(file)), { recursive: true })
            expect(await changedElsewhere(after)).toBe(false)
            // while a note hidden there does
            writeFileSync(join(other, 'Open/new.md'), HIDDEN)
            expect(await changedElsewhere(after)).toBe(true)
            rmSync(join(other, 'Open/new.md'))
        }
    })

    test('of no vault on the list do not shut a vault whole that has room for its rules', async () => {
        const other = vaultWith()
        const name = 'n'.repeat(200)
        // just under what fits: the temp folder of a Mac has a longer path
        const notes = process.platform === 'darwin' ? 50 : 60
        for (let i = 0; i < notes; i++) for (const file of [`${name}${i}/s.md`, `${name}${i}/open.md`]) {
            mkdirSync(join(other, dirname(file)), { recursive: true })
            writeFileSync(join(other, file), file.endsWith('s.md') ? HIDDEN : 'x')
        }
        const vault = vaultWith({ '.settings': RULES, 'Private/own.md': 'x' })
        register(vault, other)
        const inVault = async () => foldedOfOthers(await others(vault, 'chat')).filter(p => p.startsWith(other)).sort()
        const before = await inVault()
        expect(before).not.toContain(other)
        const folders = Array.from({ length: 250 }, (_, i) => join(copiesRoot(), `chat-${i}`))
        for (const folder of folders) mkdirSync(join(folder, 'copy'), { recursive: true })
        expect(await inVault()).toEqual(before)
        for (const folder of folders) rmSync(folder, { recursive: true })
    })

    test('stay open where the other vault hides nothing from that kind of session', async () => {
        const [vault, other] = [vaultWith(), vaultWith({ '.settings': 'folderVisibility:\n  Chat: chat-only\n', 'Chat/c.md': 'x' })]
        register(vault, other)
        expect(isDeniedPath(await others(vault, 'chat'), at('chat', other))).toBe(false)
        expect(isDeniedPath(await others(vault, 'daemon'), at('chat', other))).toBe(true)
    })

    test('are closed to a command of another vault, and those of its chats to the daemon of the vault', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })
        const vault = vaultWith({ '.settings': RULES, 'Private/own.md': 'x' })
        register(vault, other)
        const isAllowed = async (file: string, channel: 'chat' | 'daemon') => {
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, 'x')
            return (await gateCliArgs(['import', 'markdown', file, '--vault', vault], { BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: channel })).allowed
        }
        for (const channel of ['chat', 'daemon'] as const) for (const theirs of ['chat', 'daemon'] as const) expect(await isAllowed(at(theirs, other), channel), `${channel} ${theirs}`).toBe(false)
        expect(await isAllowed(at('chat', vault), 'daemon')).toBe(false)
        expect(await isAllowed(at('daemon', vault), 'daemon')).toBe(true)
        expect(await isAllowed(at('chat', vault), 'chat')).toBe(true)
    })

    test('are no vault that a command may name, but to a session that may open them', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })
        for (const vault of [vaultWith({ '.settings': RULES, 'Private/own.md': 'x' }), vaultWith()]) {
            register(vault, other)
            const isAllowed = async (of: string, theirs: 'chat' | 'daemon', channel: 'chat' | 'daemon', flag: string) => {
                const copy = dirname(at(theirs, of))
                mkdirSync(copy, { recursive: true })
                writeFileSync(join(copy, 'n.md'), 'x')
                return (await gateCliArgs(['read', 'n.md', flag, copy], { BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: channel })).allowed
            }
            for (const flag of ['--vault', '--dir']) {
                for (const channel of ['chat', 'daemon'] as const) for (const theirs of ['chat', 'daemon'] as const) expect(await isAllowed(other, theirs, channel, flag), `${flag} ${channel} ${theirs}`).toBe(false)
                expect(await isAllowed(vault, 'chat', 'daemon', flag)).toBe(false)
                expect(await isAllowed(vault, 'daemon', 'daemon', flag)).toBe(true)
                expect(await isAllowed(vault, 'chat', 'chat', flag)).toBe(true)
            }
        }
    })

    test('are not reached through a folder around them that a command names as its vault, which is as before without them', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })
        const vault = vaultWith()
        register(vault, other)
        const temp = process.env.TMPDIR
        process.env.TMPDIR = tempDir('around-copies-')
        const around = dirname(copiesRoot())
        const file = at('chat', other)
        const isAllowed = async (channel: 'chat' | 'daemon', args: string[], own = vault) => (await gateCliArgs(args, { BISMUTH_VAULT: own, BISMUTH_AGENT_CHANNEL: channel })).allowed
        writeFileSync(join(around, 'plain.md'), 'x')
        expect(await isAllowed('daemon', ['read', 'plain.md', '--vault', around])).toBe(true)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, 'x')
        for (const channel of ['chat', 'daemon'] as const)
            for (const args of [['read', relative(around, file)], ['search', 'x'], ['tree']]) expect(await isAllowed(channel, [...args, '--vault', around]), `${channel} ${args}`).toBe(false)
        // the vault of the session itself stays open but for the copy
        expect(await isAllowed('daemon', ['read', relative(around, file)], around)).toBe(false)
        if (temp === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = temp
    })

    test('are closed also where the rules of their vault cannot be read, or it was renamed', async () => {
        const [vault, other] = [vaultWith(), vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })]
        register(vault, other)
        const old = at('chat', other)
        mkdirSync(dirname(old), { recursive: true })
        writeFileSync(join(other, '.settings'), 'folderVisibility: [')
        expect(isDeniedPath(await others(vault, 'chat'), old)).toBe(true)
        writeFileSync(join(other, '.settings'), RULES)
        renameSync(other, `${other}-new`)
        register(vault, `${other}-new`)
        expect(isDeniedPath(await others(vault, 'chat'), old)).toBe(true)
        expect(isDeniedPath(await others(vault, 'chat'), at('chat', `${other}-new`))).toBe(true)
    })

    test('the rules of the sessions of a vault that hides something are not written, and not read where that is hidden', async () => {
        const [vault, other] = [vaultWith(), vaultWith({ '.settings': 'folderVisibility:\n  Chat: chat-only\n', 'Chat/c.md': 'x' })]
        register(vault, other)
        const file = join(agentSettingsDir(), 'x.json')
        const write = async (channel: 'chat' | 'daemon') => {
            const guard = guardOthersSettings(await others(vault, channel)).PreToolUse!.at(-1)!.hooks[0]!
            const said = await guard({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: '{}' }, cwd: vault } as never, undefined, { signal: new AbortController().signal })
            return JSON.stringify(said)
        }
        for (const channel of ['chat', 'daemon'] as const) {
            expect(await write(channel)).toContain('deny')
            expect((await gateCliArgs(['import', 'markdown', file, '--vault', vault], { BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: channel })).allowed).toBe(false)
        }
        expect(isDeniedPath(await others(vault, 'daemon'), file)).toBe(true)
        expect(isDeniedPath(await others(vault, 'chat'), file)).toBe(false)
        expect(existsSync(agentSettingsDir())).toBe(true)
    })

    test('rules in a file are held where notes hide themselves from the daemon alone, from when there is one', async () => {
        const [vault, other] = [vaultWith(), vaultWith({ 'c.md': '---\nvisibility: chat-only\n---\nx' })]
        for (const [session, beside] of [[vault, other], [other, vault]] as const) {
            register(session, beside)
            rmSync(agentSettingsDir(), { recursive: true, force: true })
            const before = await others(session, 'chat')
            expect(settingsOfOthers(before)).toEqual([])
            expect(await changedElsewhere(before)).toBe(false)
            mkdirSync(agentSettingsDir(), { recursive: true })
            writeFileSync(join(agentSettingsDir(), 'x.json'), '{}')
            expect(await changedElsewhere(before)).toBe(true)
            const after = await others(session, 'chat')
            expect(settingsOfOthers(after)).toContain(agentSettingsDir())
            const guard = guardOthersSettings(after).PreToolUse!.at(-1)!.hooks[0]!
            const write = async (file_path: string) => JSON.stringify(await guard({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path, content: '{}' }, cwd: session } as never, undefined, { signal: new AbortController().signal }))
            expect(await write(join(agentSettingsDir(), 'x.json'))).toContain('deny')
            expect(await write(join(session, 'Open/o.md'))).toBe('{}')
            expect(await changedElsewhere(after)).toBe(false)
        }
        rmSync(agentSettingsDir(), { recursive: true, force: true })
    })

    test('rules left in a file while nobody hides anything take nothing but their own folder from a shell', async () => {
        const [vault, other] = [vaultWith(), vaultWith()]
        register(vault, other)
        mkdirSync(agentSettingsDir(), { recursive: true })
        writeFileSync(join(agentSettingsDir(), 'x.json'), '{}')
        const entries = await others(vault, 'chat')
        expect(settingsOfOthers(entries)).toContain(agentSettingsDir())
        expect(shutPlacesOfOthers(entries)).toEqual([])
        rmSync(agentSettingsDir(), { recursive: true, force: true })
    })

    test('one that is put aside is shut to a shell of another vault too, and its folder is there to be shut', async () => {
        const [vault, other] = [vaultWith(), vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })]
        register(vault, other)
        rmSync(asideFolder(), { recursive: true, force: true })
        const entries = await others(vault, 'chat')
        expect(existsSync(asideFolder())).toBe(true)
        expect(shutPlacesOfOthers(entries)).toContain(asideFolder())
        expect(isDeniedPath(entries, join(asideFolder(), 'held/copy/n.md'))).toBe(true)
        expect(await changedElsewhere(entries)).toBe(false)
    })

    test('the folder of those rules is shut at its real place too, where the home of Bismuth is reached through a link', async () => {
        const [vault, other] = [vaultWith(), vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })]
        register(vault, other)
        const had = process.env.BISMUTH_HOME
        const real = realpathSync(tempDir('linked-home-'))
        const link = join(realpathSync(tempDir('home-link-')), 'home')
        symlinkSync(real, link)
        process.env.BISMUTH_HOME = link
        try {
            const entries = await others(vault, 'chat')
            for (const home of [link, real]) {
                expect(shutPlacesOfOthers(entries)).toContain(join(home, 'agent-settings'))
                expect(settingsOfOthers(entries)).toContain(join(home, 'agent-settings'))
                expect(isDeniedPath(entries, join(home, 'agent-settings/x.json'))).toBe(true)
            }
        } finally {
            if (had === undefined) delete process.env.BISMUTH_HOME
            else process.env.BISMUTH_HOME = had
        }
    })

    test('the folder of those rules is there before a sandbox closes it, in the only vault too', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/own.md': 'x' })
        register(vault)
        rmSync(agentSettingsDir(), { recursive: true, force: true })
        const denied = claudeSandboxDenyRead(await others(vault, 'chat'), vault)
        expect(existsSync(agentSettingsDir())).toBe(true)
        for (const path of [realpathSync(agentSettingsDir()), join(realpathSync(agentSettingsDir()), 'x.json')]) expect(holds(denied, path)).toBe(true)
    })
})
