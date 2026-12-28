import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { composeBrain, invalidateBrain } from '../src/brain'
import { gatherAskDocs } from '../src/askVault'
import { archivePage, createDaemonPage, listDaemonPages, PAGE_STATE, readPageState, resolvePage, writePageState } from '../src/daemonPages'
import { isKeptAstray, readKept, writeKept } from '../src/keptFolder'
import { createRecallService } from '../src/memoryRecall'
import { loadShownMemory, loadShownNotes } from '../src/shownMemory'
import { replaceHere } from '../src/atomicWrite'
import { standIn } from '../src/standIn'
import { isStrayLink } from '../src/strayLink'
import { makeVault, tempDir } from './helpers'

// A script an agent runs can put a link in place of a folder the app or the daemon goes by, at any moment.

const RULES = 'folderVisibility:\n  Private: hidden\n  Chat: chat-only\ndaemon:\n  enabled: true\n  recall:\n    enabled: true\n'
const note = (text: string, type = 'fact') => `---\ntype: ${type}\ntags: []\ncreated: 2026-11-10\nupdated: 2026-11-10\ndescription: ${text}\n---\n\n${text}\n`
const vaultWith = (files: Record<string, string> = {}) => realpathSync(makeVault({ '.settings': RULES, 'Open/o.md': 'x', ...files }))
const memoryOf = (vault: string) => join(vault, '.daemon/memory')
const linkAt = (vault: string, at: string, to: string) => {
    rmSync(join(vault, at), { recursive: true, force: true })
    mkdirSync(join(vault, at, '..'), { recursive: true })
    symlinkSync(to, join(vault, at))
}

const swappers: ReturnType<typeof Bun.spawn>[] = []
afterEach(() => {
    for (const s of swappers.splice(0)) s.kill('SIGKILL')
})
/** Starts swapping `folder` for a link to `target`, and back, until the test ends. */
async function swap(folder: string, target: string): Promise<() => Promise<void>> {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'support/linkSwapper.ts'), folder, target], { stdout: 'pipe' })
    swappers.push(child)
    await child.stdout.getReader().read()
    return async () => {
        child.kill('SIGKILL')
        await child.exited
    }
}

describe('standIn', () => {
    test('what is written lands in the folder that was entered, also when a link takes its place meanwhile', () => {
        const dir = realpathSync(tempDir('stand-in-'))
        for (const d of ['own', 'theirs']) mkdirSync(join(dir, d))
        writeFileSync(join(dir, 'theirs/a.json'), 'mine')
        const before = process.cwd()
        const real = standIn(join(dir, 'own'), at => {
            renameSync(join(dir, 'own'), join(dir, 'moved'))
            symlinkSync(join(dir, 'theirs'), join(dir, 'own'))
            replaceHere('a.json', 'state')
            return at
        })
        expect(real).toBe(join(dir, 'own'))
        expect(process.cwd()).toBe(before)
        expect(readFileSync(join(dir, 'theirs/a.json'), 'utf8')).toBe('mine')
        expect(readFileSync(join(dir, 'moved/a.json'), 'utf8')).toBe('state')
    })

    test('the process is back where it was after a throw, and a folder that is not there is not entered', () => {
        const before = process.cwd()
        expect(() => standIn(tempDir('stand-in-'), () => { throw new Error('x') })).toThrow('x')
        expect(process.cwd()).toBe(before)
        expect(standIn('/no/such/folder', () => 1)).toBeUndefined()
    })
})

describe('memory that a link leads to hidden notes', () => {
    const hidden = () => vaultWith({ 'Private/a.md': note('SECRET alpha'), 'Private/now.md': note('SECRET now', 'now'), 'Chat/a.md': note('CHATTY alpha'), '.daemon/x': '' })

    test('is not loaded, a chat-only folder for the daemon alone', async () => {
        const vault = hidden()
        const names = async (channel: 'chat' | 'daemon') => (await loadShownNotes(memoryOf(vault), channel)).map(n => n.name)
        linkAt(vault, '.daemon/memory', join(vault, 'Private'))
        expect([await names('chat'), await names('daemon')]).toEqual([[], []])
        linkAt(vault, '.daemon/memory', join(vault, 'Chat'))
        expect([await names('chat'), await names('daemon')]).toEqual([['a'], []])
    })

    test('one kept in a visible folder, or outside the vault, is loaded; one outside that is hidden is not', async () => {
        const vault = vaultWith({ 'Mem/a.md': note('seen'), '.daemon/x': '' })
        const away = realpathSync(makeVault({ 'b.md': note('away') }))
        const names = async () => (await loadShownNotes(memoryOf(vault), 'daemon')).map(n => n.name)
        linkAt(vault, '.daemon/memory', join(vault, 'Mem'))
        expect(await names()).toEqual(['a'])
        linkAt(vault, '.daemon/memory', away)
        expect(await names()).toEqual(['b'])
        symlinkSync(away, join(vault, 'Private'))
        expect(await names()).toEqual([])
    })

    test('is in no brain, no recall and no ask', async () => {
        const vault = hidden()
        linkAt(vault, '.daemon/memory', join(vault, 'Private'))
        const memoryDir = memoryOf(vault)
        for (const channel of ['chat', 'daemon'] as const) {
            invalidateBrain(vault)
            expect((await composeBrain({ vaultDir: vault, memoryDir, channel })) ?? '').not.toContain('SECRET')
            const svc = createRecallService({ memoryDir: () => memoryDir, settings: () => ({ enabled: true, midTurn: true, semantic: false }), embedder: () => null, vault })
            for (const mode of ['prompt', 'session-start'] as const) {
                const r = await svc.recall({ mode, sessionId: 's', prompt: 'SECRET alpha', channel })
                expect(r.context ?? '').not.toContain('SECRET')
            }
            const docs = await gatherAskDocs({ vault, question: 'SECRET alpha', now: new Date(), memoryDir, channel, hits: [], allowed: () => true })
            expect(docs).toEqual([])
        }
    })

    test('the same graph in its own place is in the brain, recall and ask', async () => {
        const vault = vaultWith({ '.daemon/memory/a.md': note('SHOWN alpha'), '.daemon/memory/sub/b.md': note('SHOWN beta') })
        const memoryDir = memoryOf(vault)
        expect((await loadShownNotes(memoryDir, 'daemon')).map(n => n.name).sort()).toEqual(['a', 'sub/b'])
        expect(await composeBrain({ vaultDir: vault, memoryDir, channel: 'daemon' })).toContain('SHOWN')
        const docs = await gatherAskDocs({ vault, question: 'SHOWN alpha', now: new Date(), memoryDir, channel: 'chat', hits: [], allowed: () => true })
        expect(docs.map(d => d.text)).toContain(note('SHOWN alpha'))
    })

    test('the text of a note that was hidden after the load is not given', async () => {
        const vault = vaultWith({ '.daemon/memory/a.md': note('SHOWN alpha') })
        const shown = await loadShownMemory(memoryOf(vault), 'chat')
        expect(shown.textOf(shown.notes[0]!)).toContain('SHOWN')
        writeFileSync(join(memoryOf(vault), 'a.md'), '---\nvisibility: hidden\n---\nSECRET\n')
        expect(shown.textOf(shown.notes[0]!)).toBeNull()
    })

    test('a folder that is hidden between two loads shows nothing in the second', async () => {
        const vault = vaultWith({ 'Mem/a.md': note('alpha'), '.daemon/x': '' })
        linkAt(vault, '.daemon/memory', join(vault, 'Mem'))
        expect(await loadShownNotes(memoryOf(vault), 'chat')).toHaveLength(1)
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Mem: hidden\n')
        expect(await loadShownNotes(memoryOf(vault), 'chat')).toEqual([])
    })

    test('a note that comes into a linked hidden folder between two loads is not shown', async () => {
        const all = note('open').replace('type:', 'visibility: all\ntype:')
        const vault = vaultWith({ 'Private/open.md': all, '.daemon/x': '' })
        linkAt(vault, '.daemon/memory', join(vault, 'Private'))
        const names = async () => (await loadShownNotes(memoryOf(vault), 'chat')).map(n => n.name)
        expect(await names()).toEqual(['open'])
        writeFileSync(join(vault, 'Private/new.md'), note('SECRET'))
        expect(await names()).toEqual(['open'])
        writeFileSync(join(vault, 'Private/open.md'), note('SECRET now'))
        expect(await names()).toEqual([])
    })

    test('a graph that is moved into a hidden folder between two loads is not shown', async () => {
        const all = note('open').replace('type:', 'visibility: all\ntype:')
        const vault = vaultWith({ 'Private/open.md': all, 'Mem/a.md': note('SECRET'), '.daemon/x': '' })
        linkAt(vault, '.daemon/memory', join(vault, 'Mem'))
        expect(await loadShownNotes(memoryOf(vault), 'chat')).toHaveLength(1)
        renameSync(join(vault, 'Mem'), join(vault, 'Private/Mem'))
        linkAt(vault, '.daemon/memory', join(vault, 'Private/Mem'))
        expect(await loadShownNotes(memoryOf(vault), 'chat')).toEqual([])
    })

    test('a fast swap of the folder for a link shows no hidden note, nor its text', async () => {
        const vault = vaultWith({ 'Private/a.md': note('SECRET alpha'), '.daemon/memory/a.md': note('SHOWN alpha') })
        const stop = await swap(memoryOf(vault), join(vault, 'Private'))
        const seen = new Set<string>()
        for (const end = Date.now() + 1500; Date.now() < end; ) {
            // the folder can be gone at each of its tries
            const shown = await loadShownMemory(memoryOf(vault), 'chat').catch(() => null)
            if (!shown) continue
            for (const n of shown.notes) seen.add(n.content.trim()).add(shown.textOf(n)?.includes('SECRET') ? 'SECRET text' : 'ok')
        }
        await stop()
        expect([...seen].filter(t => t.includes('SECRET'))).toEqual([])
        expect([...seen]).toContain('SHOWN alpha')
    }, 15_000)
})

describe('the state of pages and buttons', () => {
    test('a fast swap of the state folder writes over no hidden file, and reads none', async () => {
        const theirs = '{"status":"done","daemonNote":"SECRET"}'
        const vault = vaultWith({ 'Private/a.json': theirs })
        mkdirSync(join(vault, PAGE_STATE), { recursive: true })
        const stop = await swap(join(vault, PAGE_STATE), join(vault, 'Private'))
        const read = new Set<string | null>()
        let writes = 0
        for (const end = Date.now() + 1500; Date.now() < end; ) {
            try {
                writeKept(vault, PAGE_STATE, 'a.json', 'state', () => true)
                writes++
            } catch {
                // five swaps in a row fell in the same instant as a try
            }
            read.add(readKept(vault, PAGE_STATE, 'a.json'))
        }
        await stop()
        expect(writes).toBeGreaterThan(0)
        expect([...read].filter(t => t?.includes('SECRET'))).toEqual([])
        expect(readFileSync(join(vault, 'Private/a.json'), 'utf8')).toBe(theirs)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a.json'])
    }, 15_000)

    const PAGE = '---\ntype: daemon-page\ntitle: A\nactions:\n  - id: no\n    label: No\n---\n\nbody\n'
    const OLD = JSON.stringify({ status: 'done', completedAt: '2020-01-01T00:00:00.000Z' })

    for (const how of ['is a link outside the vault', 'holds a link outside the vault'])
        test(`a press, archiving and the cleanup leave the files of a hidden folder that ${how}`, () => {
            const vault = vaultWith({ '.daemon/pages/a.md': PAGE, '.daemon/pages/b.md': PAGE })
            const away = realpathSync(makeVault({ 'a.json': OLD, 'b.json': OLD }))
            if (how.startsWith('is')) symlinkSync(away, join(vault, 'Private'))
            else {
                mkdirSync(join(vault, 'Private/deep'), { recursive: true })
                symlinkSync(away, join(vault, 'Private/deep/kept'))
            }
            linkAt(vault, PAGE_STATE, away)
            expect(isStrayLink(vault, PAGE_STATE)).toBe(true)
            expect(listDaemonPages(vault, 1).map(p => p.status)).toEqual(['pending', 'pending'])
            archivePage(vault, '.daemon/pages/b.md')
            expect(lstatSync(join(vault, PAGE_STATE)).isSymbolicLink()).toBe(true)
            resolvePage(vault, '.daemon/pages/a.md', 'no')
            expect(readPageState(vault, 'a')?.status).toBe('dismissed')
            expect(lstatSync(join(vault, PAGE_STATE)).isDirectory()).toBe(true)
            expect(readdirSync(away).map(f => readFileSync(join(away, f), 'utf8'))).toEqual([OLD, OLD])
        })

    test('pages in a hidden folder outside the vault are not archived or cleaned up', () => {
        const vault = vaultWith({ '.daemon/x': '' })
        const away = realpathSync(makeVault({ 'a.md': PAGE, '.state/a.json': OLD }))
        symlinkSync(away, join(vault, 'Private'))
        linkAt(vault, '.daemon/pages', away)
        listDaemonPages(vault, 1)
        expect(() => archivePage(vault, '.daemon/pages/a.md')).toThrow('is a link to another folder')
        expect(existsSync(join(away, 'a.md'))).toBe(true)
    })

    test('a folder the person keeps outside is used, and is left alone while .settings cannot be read', () => {
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE })
        const mine = realpathSync(tempDir('mine-'))
        linkAt(vault, PAGE_STATE, mine)
        writeKept(vault, PAGE_STATE, 'a.json', OLD, () => true)
        expect(readFileSync(join(mine, 'a.json'), 'utf8')).toBe(OLD)
        writeFileSync(join(vault, '.settings'), 'folderVisibility: [')
        expect(isKeptAstray(vault, PAGE_STATE)).toBe(true)
        expect(() => writeKept(vault, PAGE_STATE, 'a.json', 'x', () => true)).toThrow('cannot tell whether')
        expect(lstatSync(join(vault, PAGE_STATE)).isSymbolicLink()).toBe(true)
        expect(readFileSync(join(mine, 'a.json'), 'utf8')).toBe(OLD)
    })

    test('a state file that is a link itself is not read, and is replaced by a write', () => {
        const vault = vaultWith({ 'Private/a.json': OLD })
        linkAt(vault, `${PAGE_STATE}/a.json`, join(vault, 'Private/a.json'))
        expect(readPageState(vault, 'a')).toBeNull()
        writeKept(vault, PAGE_STATE, 'a.json', '{"status":"pending"}', () => true)
        expect(readPageState(vault, 'a')?.status).toBe('pending')
        expect(readFileSync(join(vault, 'Private/a.json'), 'utf8')).toBe(OLD)
    })

    // each makes `away` a hidden place that no hidden folder of the vault leads to by itself
    const hiddenBy: Record<string, (vault: string, away: string) => void> = {
        'a link in the folder outside that a hidden one leads to': (vault, away) => {
            const between = realpathSync(tempDir('between-'))
            symlinkSync(between, join(vault, 'Private'))
            symlinkSync(away, join(between, 'more'))
        },
        'a link to one file in it': (vault, away) => {
            mkdirSync(join(vault, 'Private'))
            symlinkSync(join(away, 'a.json'), join(vault, 'Private/x.json'))
        },
        'a link to a folder around it': (vault, away) => symlinkSync(join(away, '..'), join(vault, 'Private')),
    }
    for (const [how, hide] of Object.entries(hiddenBy))
        test(`a state folder is no page's when it is hidden by ${how}`, () => {
            const top = realpathSync(tempDir('top-'))
            const away = join(top, 'away')
            mkdirSync(away)
            for (const f of ['a.json', 'b.json']) writeFileSync(join(away, f), OLD)
            const vault = vaultWith({ '.daemon/pages/a.md': PAGE, '.daemon/pages/b.md': PAGE })
            hide(vault, away)
            linkAt(vault, PAGE_STATE, away)
            expect(listDaemonPages(vault, 1).map(p => p.status)).toEqual(['pending', 'pending'])
            archivePage(vault, '.daemon/pages/b.md')
            resolvePage(vault, '.daemon/pages/a.md', 'no')
            expect(readdirSync(away).map(f => readFileSync(join(away, f), 'utf8'))).toEqual([OLD, OLD])
        })

    test('a vault inside the folder that a hidden one leads to is still its own', () => {
        const top = realpathSync(tempDir('top-'))
        const vault = join(top, 'vault')
        mkdirSync(join(vault, PAGE_STATE), { recursive: true })
        writeFileSync(join(vault, '.settings'), RULES)
        symlinkSync(top, join(vault, 'Private'))
        writeKept(vault, PAGE_STATE, 'a.json', OLD, () => true)
        expect(readKept(vault, PAGE_STATE, 'a.json')).toBe(OLD)
    })

    for (const daemon of ['in the vault', 'kept elsewhere'])
        test(`a rule on .daemon, ${daemon}, does not make the person's own state folder outside a hidden one`, () => {
            const vault = vaultWith({ '.daemon/pages/a.md': PAGE, '.settings': 'folderVisibility:\n  .daemon: chat-only\n' })
            const [mine, far] = [realpathSync(tempDir('mine-')), realpathSync(tempDir('far-'))]
            if (daemon !== 'in the vault') {
                renameSync(join(vault, '.daemon'), join(far, 'd'))
                symlinkSync(join(far, 'd'), join(vault, '.daemon'))
            }
            linkAt(vault, PAGE_STATE, mine)
            writeFileSync(join(mine, 'a.json'), OLD)
            expect(readPageState(vault, 'a')?.status).toBe('done')
            writeKept(vault, PAGE_STATE, 'b.json', OLD, () => true)
            expect(lstatSync(join(vault, PAGE_STATE)).isSymbolicLink()).toBe(true)
            expect(readdirSync(mine).sort()).toEqual(['a.json', 'b.json'])
        })

    test('while .settings cannot be read, a page whose state is kept outside is not archived or pressed', () => {
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE })
        const mine = realpathSync(tempDir('mine-'))
        linkAt(vault, PAGE_STATE, mine)
        writePageState(vault, 'a', { status: 'working' })
        writeFileSync(join(vault, '.settings'), 'folderVisibility: [')
        expect(() => archivePage(vault, '.daemon/pages/a.md')).toThrow('cannot tell whether')
        expect(() => resolvePage(vault, '.daemon/pages/a.md', 'no')).toThrow('cannot tell whether')
        expect(existsSync(join(vault, '.daemon/pages/a.md'))).toBe(true)
        writeFileSync(join(vault, '.settings'), RULES)
        expect(() => archivePage(vault, '.daemon/pages/a.md')).toThrow('being worked on')
    })

    test('a system that names the entered path as the current folder changes nothing', () => {
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE, 'Private/a.json': OLD })
        linkAt(vault, PAGE_STATE, join(vault, 'Private'))
        const real = process.cwd
        const chdir = process.chdir
        let at = real()
        process.chdir = dir => {
            chdir.call(process, dir)
            at = dir
        }
        process.cwd = () => at
        try {
            expect(readKept(vault, PAGE_STATE, 'a.json')).toBeNull()
            archivePage(vault, '.daemon/pages/a.md')
        } finally {
            process.cwd = real
            process.chdir = chdir
        }
        expect(readFileSync(join(vault, 'Private/a.json'), 'utf8')).toBe(OLD)
    })

    test('a write behind a linked pages folder makes nothing where the link leads', () => {
        const vault = vaultWith({ 'Private/n.md': 'x', '.daemon/x': '' })
        linkAt(vault, '.daemon/pages', join(vault, 'Private'))
        expect(() => writeKept(vault, PAGE_STATE, 'a.json', 'x', () => true)).toThrow('behind a link')
        expect(readdirSync(join(vault, 'Private'))).toEqual(['n.md'])
    })

    test('a new page does not take over the state an earlier one of its name left', () => {
        const vault = vaultWith({ [`${PAGE_STATE}/a.json`]: OLD })
        createDaemonPage(vault, { slug: 'a', body: 'x' })
        expect(listDaemonPages(vault, 1).map(p => p.status)).toEqual(['pending'])
    })

    for (const rules of [['Private: hidden', '.daemon: chat-only'], ['.daemon: chat-only', 'Private: hidden']])
        test(`a hidden folder that the state link leads to as well stays hidden, with the rules ${rules.join(', ')}`, () => {
            const vault = vaultWith({ '.settings': `folderVisibility:\n  ${rules.join('\n  ')}\n`, '.daemon/pages/a.md': PAGE })
            const away = realpathSync(makeVault({ 'a.json': OLD }))
            symlinkSync(away, join(vault, 'Private'))
            linkAt(vault, PAGE_STATE, away)
            expect(listDaemonPages(vault, 1).map(p => p.status)).toEqual(['pending'])
            expect(readdirSync(away)).toEqual(['a.json'])
        })

    test('a file that is no page state is not deleted from the folder the person keeps the states in', () => {
        const mine = realpathSync(makeVault({ 'package.json': '{"name":"x"}' }))
        const vault = vaultWith({ '.daemon/x': '' })
        linkAt(vault, PAGE_STATE, mine)
        createDaemonPage(vault, { slug: 'package', body: 'x' })
        archivePage(vault, '.daemon/pages/package.md')
        expect(readFileSync(join(mine, 'package.json'), 'utf8')).toBe('{"name":"x"}')
    })

    test('a broken link in a hidden folder breaks neither the list nor a press', () => {
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE, 'Private/n.md': 'x' })
        const [mine, away] = [realpathSync(tempDir('mine-')), realpathSync(makeVault({ file: 'x' }))]
        symlinkSync(join(away, 'loop'), join(away, 'loop'))
        for (const [name, to] of [['l', join(away, 'loop')], ['f', join(away, 'file/x')], ['n', join(away, 'n'.repeat(300))]] as const) symlinkSync(to, join(vault, 'Private', name))
        linkAt(vault, PAGE_STATE, mine)
        expect(listDaemonPages(vault, 1)).toHaveLength(1)
        resolvePage(vault, '.daemon/pages/a.md', 'no')
        expect(readdirSync(mine)).toEqual(['a.json'])
    })

    test('a state that another process keeps rewriting is always found', async () => {
        const vault = vaultWith({ [`${PAGE_STATE}/a.json`]: OLD })
        const script = `const fs=require('fs');console.log(1);for(;;){fs.writeFileSync('t',process.argv[1]);fs.renameSync('t','a.json')}`
        const child = Bun.spawn([process.execPath, '-e', script, OLD], { cwd: join(vault, PAGE_STATE), stdout: 'pipe' })
        swappers.push(child)
        await child.stdout.getReader().read()
        let missed = 0
        for (let i = 0; i < 5000; i++) if (readKept(vault, PAGE_STATE, 'a.json') !== OLD) missed++
        expect(missed).toBe(0)
    })
})
