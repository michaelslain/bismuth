import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pressButton } from '../src/buttons/buttonState'
import { createDaemonPage, listDaemonPages, PAGE_STATE, readPageFile, readPageState, resolvePage, unjudgedPages, writePageState } from '../src/daemonPages'
import { isKeptUnknown, makeKeptFolder, writeKept } from '../src/keptFolder'
import { isDaemonFolder } from '../src/daemonFolders'
import { moveEntry } from '../src/files'
import { guardOutsideWrites, unguardOutsideWrites } from '../src/outsideWrite'
import { allowAlways, outsideWritesFile, setFullAuto } from '../src/outsideWriteStore'
import { daemonPlaceKind, isStrayLink } from '../src/strayLink'
import { createCron, createCronFromTemplate, createProcess, deleteCron, deleteProcess, runCron, setCronEnabled, setProcessEnabled } from '../src/daemon'
import { migrateDreamSwitch, pendingEnabled, withEnabled } from '../src/seededCronSwitch'
import { reconcileSettings, retiredKeysPresent, setSettingInFile } from '../src/settings'
import { loadShownNotes } from '../src/shownMemory'
import { closedPlaceCheck } from '../src/visibilityCliGate'
import { folderRestricted } from '../src/visibilityFilter'
import { createDenyEntries } from '../src/server/denyMemo'
import { absDenyPaths, buildDenyPaths, changedElsewhere, closedPlaces, hidesAnything, isDeniedPath, sandboxDenyRead, unseenForms } from '../src/visibility'
import { writeKeptTrigger, writeTrigger } from '../src/writeTrigger'
import { makeVault, tempDir } from './helpers'

const PAGE = '---\ntype: daemon-page\ntitle: A\nactions:\n  - id: go\n    label: Go\n    prompt: x\n---\n\nbody\n'
const RULES = 'folderVisibility:\n  Private: hidden\n  Chat: chat-only\n'

const restoreEnv = (key: string, value: string | undefined) => (value === undefined ? delete process.env[key] : (process.env[key] = value))
const priorDaemon = process.env.BISMUTH_DAEMON_DIR
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('elsewhere-daemon-')
})
const swappers: ReturnType<typeof Bun.spawn>[] = []
afterEach(() => {
    for (const s of swappers.splice(0)) s.kill('SIGKILL')
    restoreEnv('BISMUTH_DAEMON_DIR', priorDaemon)
})
const register = (...vaults: string[]) => writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify(vaults))
const vaultWith = (files: Record<string, string> = {}) => realpathSync(makeVault({ '.settings': '', 'Open/o.md': 'x', ...files }))
const linkAt = (vault: string, at: string, to: string) => {
    rmSync(join(vault, at), { recursive: true, force: true })
    mkdirSync(join(vault, at, '..'), { recursive: true })
    symlinkSync(to, join(vault, at))
}
/** Swaps `folder` for a link to `target`, and back, until the test ends. */
async function swap(folder: string, target: string): Promise<void> {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'support/linkSwapper.ts'), folder, target], { stdout: 'pipe' })
    swappers.push(child)
    await child.stdout.getReader().read()
}
/** Runs `step` over and over while a script swaps, and returns how often it did not throw. */
function during(step: (i: number) => void, ms = 1500): number {
    let done = 0
    let i = 0
    for (const end = Date.now() + ms; Date.now() < end; i++) {
        try {
            step(i)
            done++
        } catch {
            // refused while the link was there
        }
    }
    return done
}

describe('.daemon/pages that leads to a folder another vault hides', () => {
    /** Two vaults, and where the pages of the first lead. */
    const ways: Record<string, (other: string) => string> = {
        'hidden in that vault': other => join(other, 'Private'),
        'a folder in a hidden one': other => join(other, 'Private/deep'),
        'chat-only in that vault': other => join(other, 'Chat'),
        'outside both, by a link in a hidden folder': other => {
            const away = realpathSync(tempDir('away-'))
            symlinkSync(away, join(other, 'Private/away'))
            return away
        },
    }
    for (const [how, lead] of Object.entries(ways))
        test(`${how}: no page is listed, read, answered or made there`, async () => {
            const other = vaultWith({ '.settings': RULES, 'Private/deep/x.md': 'x', 'Chat/c.md': 'x' })
            const vault = vaultWith()
            register(vault, other)
            const to = lead(other)
            writeFileSync(join(to, 'diary.md'), PAGE)
            const before = readdirSync(to)
            linkAt(vault, '.daemon/pages', to)
            expect(isStrayLink(vault, '.daemon/pages')).toBe(true)
            expect(listDaemonPages(vault, 7)).toEqual([])
            expect(readPageFile(vault, 'diary')).toBeNull()
            expect(() => resolvePage(vault, '.daemon/pages/diary.md', 'go')).toThrow('page not found')
            expect(() => createDaemonPage(vault, { slug: 'new' })).toThrow('is a link to another folder')
            expect(readdirSync(to)).toEqual(before)
            const denied = await buildDenyPaths(vault, 'daemon')
            expect(isDeniedPath(denied, '.daemon/pages/diary.md')).toBe(true)
            expect(isDeniedPath(denied, join(to, 'diary.md'))).toBe(true)
            expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), '.daemon/pages/diary.md')).toBe(!how.startsWith('chat-only'))
        })

    test('a folder that the other vault shows is the person’s own arrangement', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/x.md': 'x', 'Inbox/a.md': PAGE })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon/pages', join(other, 'Inbox'))
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['a'])
        expect(await buildDenyPaths(vault, 'daemon')).toEqual([])
    })

    for (const [what, spoil] of Object.entries({
        'the rules of the other vault': (other: string) => writeFileSync(join(other, '.settings'), 'folderVisibility: ['),
        'the list of vaults': () => writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), '{'),
    }))
        test(`while ${what} cannot be read, nothing there is a page, and the link stays`, async () => {
            const other = vaultWith({ 'Inbox/a.md': PAGE })
            const vault = vaultWith()
            register(vault, other)
            linkAt(vault, '.daemon/pages', join(other, 'Inbox'))
            spoil(other)
            expect(listDaemonPages(vault, 7)).toEqual([])
            expect(isKeptUnknown(vault, '.daemon/pages')).toBe(true)
            expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), '.daemon/pages/a.md')).toBe(true)
            expect(lstatSync(join(vault, '.daemon/pages')).isSymbolicLink()).toBe(true)
        })

    test('the trash of a vault that hides something, a folder above the hidden one, and one that is shut', async () => {
        const other = vaultWith({ '.settings': RULES, '.trash/1-n.md': PAGE, 'Notes/a.md': PAGE, 'Private/x.md': 'x' })
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Notes/Private: hidden\n')
        mkdirSync(join(other, 'Notes/Private'))
        writeFileSync(join(other, 'Notes/Private/k.md'), 'mine')
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon/pages', join(other, '.trash'))
        expect(listDaemonPages(vault, 7)).toEqual([])
        linkAt(vault, '.daemon/pages', join(other, 'Notes'))
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['a'])
        const denied = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(denied, '.daemon/pages/Private/k.md')).toBe(true)
        expect(isDeniedPath(denied, '.daemon/pages/a.md')).toBe(false)
    })

    test.skipIf(process.getuid?.() === 0)('a hidden folder that a script has shut may lead there', () => {
        const other = vaultWith({ '.settings': RULES, 'Private/x.md': 'x', 'Inbox/a.md': PAGE })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon/pages', join(other, 'Inbox'))
        chmodSync(join(other, 'Private'), 0o000)
        try {
            expect(listDaemonPages(vault, 7)).toEqual([])
            expect(isKeptUnknown(vault, '.daemon/pages')).toBe(true)
        } finally {
            chmodSync(join(other, 'Private'), 0o755)
        }
    })

    for (const rule of ['.daemon: hidden', 'Private: hidden'])
        test(`an inbox outside that both vaults keep is still one, with ${rule} in the other`, () => {
            const [mine, state] = [realpathSync(makeVault({ 'a.md': PAGE })), realpathSync(tempDir('state-'))]
            const other = vaultWith({ '.settings': `folderVisibility:\n  ${rule}\n`, 'Private/n.md': 'x' })
            const vault = vaultWith()
            register(vault, other)
            for (const v of [vault, other]) linkAt(v, '.daemon/pages', mine)
            symlinkSync(state, join(mine, '.state'))
            writePageState(vault, 'a', { status: 'done' })
            expect(listDaemonPages(vault, 7).map(p => p.status)).toEqual(['done'])
            expect(lstatSync(join(mine, '.state')).isSymbolicLink()).toBe(true)
        })

    test('a vault in a hidden folder of another keeps its inbox outside, and pages with a second name', () => {
        const outer = vaultWith({ '.settings': 'folderVisibility:\n  Work: hidden\n' })
        const vault = join(outer, 'Work')
        mkdirSync(join(vault, '.daemon/pages'), { recursive: true })
        writeFileSync(join(vault, '.settings'), '')
        writeFileSync(join(vault, '.daemon/pages/a.md'), PAGE)
        register(vault, outer)
        linkSync(join(vault, '.daemon/pages/a.md'), join(tempDir('snapshot-'), 'a.md'))
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['a'])
        linkAt(vault, '.daemon/pages', realpathSync(makeVault({ 'b.md': PAGE })))
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['b'])
    })

    test('a deleted link in the trash of another vault hides nothing', () => {
        const mine = realpathSync(makeVault({ 'a.md': PAGE }))
        const other = vaultWith({ '.settings': RULES, '.trash/1-n.md': 'x' })
        symlinkSync(mine, join(other, '.trash/2-shortcut'))
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon/pages', mine)
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['a'])
    })

    test('a vault in a hidden folder shares its inbox outside with a third', () => {
        const mine = realpathSync(makeVault({ 'a.md': PAGE }))
        const outer = vaultWith({ '.settings': 'folderVisibility:\n  Work: hidden\n', 'Work/.settings': '' })
        const third = vaultWith()
        register(third, outer, join(outer, 'Work'))
        linkAt(join(outer, 'Work'), '.daemon/pages', mine)
        linkAt(third, '.daemon/pages', mine)
        for (const v of [third, join(outer, 'Work')]) expect(listDaemonPages(v, 7).map(p => p.slug)).toEqual(['a'])
        // the vault around it hides it all, inbox and .daemon included
        linkAt(outer, '.daemon/pages', mine)
        expect(listDaemonPages(outer, 7)).toEqual([])
        linkAt(outer, '.daemon/pages', realpathSync(makeVault({ 'b.md': PAGE })))
        linkSync(join(mine, 'a.md'), join(outer, '.daemon/pages/c.md'))
        expect(listDaemonPages(outer, 7).map(p => p.slug)).toEqual(['b'])
    })

    test('the .daemon that a vault in a hidden folder keeps elsewhere', async () => {
        const daemon = realpathSync(makeVault({ 'identity.md': 'SECRET', 'pages/a.md': PAGE }))
        const outer = vaultWith({ '.settings': 'folderVisibility:\n  Work: hidden\n', 'Work/.settings': '' })
        linkAt(join(outer, 'Work'), '.daemon', daemon)
        for (const vault of [vaultWith(), outer]) {
            register(vault, outer, join(outer, 'Work'))
            linkAt(vault, '.daemon/pages', daemon)
            expect(listDaemonPages(vault, 7)).toEqual([])
            expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), '.daemon/pages/identity.md')).toBe(true)
        }
        expect(listDaemonPages(join(outer, 'Work'), 7).map(p => p.slug)).toEqual(['a'])
    })

    test('the inbox and the .daemon that another vault hides, also one it keeps elsewhere', async () => {
        const daemon = realpathSync(makeVault({ 'secret.md': PAGE, 'pages/secret.md': PAGE }))
        for (const isElsewhere of [false, true]) {
            const other = vaultWith({ '.settings': 'folderVisibility:\n  .daemon: hidden\n', '.daemon/secret.md': PAGE, '.daemon/pages/secret.md': PAGE })
            if (isElsewhere) linkAt(other, '.daemon', daemon)
            const vault = vaultWith({ '.daemon/pages/a.md': PAGE })
            register(vault, other)
            linkSync(join(other, '.daemon/pages/secret.md'), join(vault, '.daemon/pages/b.md'))
            linkSync(join(other, '.daemon/secret.md'), join(vault, '.daemon/pages/c.md'))
            expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['a'])
            for (const to of ['.daemon', '.daemon/pages']) {
                linkAt(vault, '.daemon/pages', realpathSync(join(other, to)))
                expect(listDaemonPages(vault, 7)).toEqual([])
                expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), '.daemon/pages/secret.md')).toBe(true)
            }
        }
    })

    test('a page in an inbox outside is still renamed while the rules cannot be read', async () => {
        const vault = vaultWith()
        register(vault, vaultWith({ '.settings': 'folderVisibility: [' }))
        const mine = realpathSync(makeVault({ 'a.md': PAGE }))
        linkAt(vault, '.daemon/pages', mine)
        await moveEntry(vault, '.daemon/pages/a.md', '.daemon/pages/b.md')
        expect(existsSync(join(mine, 'b.md'))).toBe(true)
        // a file of the person's with the name of a state stays
        mkdirSync(join(mine, '.state'), { recursive: true })
        writeFileSync(join(mine, '.state/b.json'), '{"status":"done"}')
        writeFileSync(join(mine, '.state/c.json'), 'mine')
        await moveEntry(vault, '.daemon/pages/b.md', '.daemon/pages/c.md')
        expect(readFileSync(join(mine, '.state/c.json'), 'utf8')).toBe('mine')
    })

    test('a rule set in the other vault counts at the next look', () => {
        const other = vaultWith({ 'Inbox/a.md': PAGE })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon/pages', join(other, 'Inbox'))
        expect(listDaemonPages(vault, 7)).toHaveLength(1)
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Inbox: hidden\n')
        expect(listDaemonPages(vault, 7)).toEqual([])
    })

    test('a page is not moved, and no link of the person’s blamed, while the rules cannot be read', () => {
        const other = vaultWith({ '.settings': 'folderVisibility: [' })
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE })
        register(vault, other)
        linkAt(vault, PAGE_STATE, realpathSync(tempDir('state-')))
        expect(() => moveEntry(vault, '.daemon/pages/a.md', '.daemon/pages/b.md')).toThrow('cannot tell whether')
    })

    test('pages in their own place need nothing of another vault', () => {
        const other = vaultWith({ '.settings': 'folderVisibility: [' })
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE })
        register(vault, other)
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['a'])
    })
})

describe('a hard link in .daemon/pages', () => {
    const slugs = (vault: string) => listDaemonPages(vault, 7).map(p => p.slug)
    const linked = (files: Record<string, string>, note: string, of?: string) => {
        const vault = vaultWith({ '.settings': RULES, '.daemon/pages/a.md': PAGE, ...files })
        linkSync(join(of ?? vault, note), join(vault, '.daemon/pages/diary.md'))
        return vault
    }

    test('to a note is no page, whatever hides the note', () => {
        const notes: Record<string, string> = {
            'Private/n.md': 'mine',
            'Private/deep/page.md': PAGE,
            'Chat/page.md': PAGE,
            '.trash/1-page.md': PAGE,
            'Open/own.md': `---\nvisibility: hidden\ntype: daemon-page\n---\nmine`,
            'Open/base.md': '{"type":"base","visibility":"hidden"}',
            'Open/plain.md': 'mine',
        }
        for (const [note, text] of Object.entries(notes)) {
            const vault = linked({ [note]: text }, note)
            expect(slugs(vault), note).toEqual(['a'])
            expect(readPageFile(vault, 'diary'), note).toBeNull()
            expect(() => resolvePage(vault, '.daemon/pages/diary.md', 'go'), note).toThrow('page not found')
            expect(readFileSync(join(vault, note), 'utf8'), note).toBe(text)
        }
    })

    test('to a page that another vault hides is no page', () => {
        const other = vaultWith({ '.settings': RULES, 'Private/page.md': PAGE })
        const vault = linked({}, 'Private/page.md', other)
        register(other)
        expect(slugs(vault)).toEqual(['a'])
    })

    test('of a page that a snapshot outside keeps is still a page', () => {
        const vault = vaultWith({ '.settings': RULES, '.daemon/pages/a.md': PAGE, 'Private/n.md': 'x' })
        linkSync(join(vault, '.daemon/pages/a.md'), join(tempDir('snapshot-'), 'a.md'))
        expect(slugs(vault)).toEqual(['a'])
    })

    test('that comes and goes gives the text of the note at no moment', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/n.md': 'SECRET', 'Private/page.md': PAGE.replace('body', 'SECRET'), 'Open/own.md': PAGE.replace('type:', 'visibility: hidden\ntype:').replace('body', 'SECRET'), '.daemon/pages/a.md': PAGE })
        const loop = `const f=require('node:fs');console.log(1);for(;;)for(const[a,b]of[['Private/n.md','n'],['Private/page.md','page'],['Open/own.md','own']]){f.linkSync(a,'.daemon/pages/'+b+'.md');f.unlinkSync('.daemon/pages/'+b+'.md')}`
        const child = Bun.spawn([process.execPath, '-e', loop], { cwd: vault, stdout: 'pipe' })
        swappers.push(child)
        await child.stdout.getReader().read()
        let leaks = 0
        for (const end = Date.now() + 3000; Date.now() < end; ) {
            for (const slug of ['n', 'page', 'own']) if (readPageFile(vault, slug)?.includes('SECRET')) leaks++
            if (listDaemonPages(vault, 7).some(p => p.body.includes('SECRET'))) leaks++
        }
        expect(leaks).toBe(0)
    }, 15_000)

    test('of a page is waited for while it cannot be told what is hidden, and one just written is shown', () => {
        const other = vaultWith({ '.settings': 'folderVisibility: [' })
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE, '.daemon/pages/b.md': PAGE })
        register(vault, other)
        linkSync(join(vault, '.daemon/pages/a.md'), join(tempDir('snapshot-'), 'a.md'))
        expect(slugs(vault)).toEqual(['b'])
        expect(unjudgedPages(vault)).toEqual(['a.md'])
    })

    test('a page that hides itself from agents stays in the person’s inbox', () => {
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE.replace('type:', 'visibility: hidden\ntype:'), '.daemon/pages/b.md': '---\nvisibility: hidden\n---\nbody' })
        expect(slugs(vault).sort()).toEqual(['a', 'b'])
    })

    test('a rule on .daemon does not take the pages with a second name out of the inbox', () => {
        const vault = vaultWith({ '.settings': 'folderVisibility:\n  .daemon: chat-only\n', '.daemon/pages/a.md': PAGE })
        linkSync(join(vault, '.daemon/pages/a.md'), join(tempDir('snapshot-'), 'a.md'))
        expect(slugs(vault)).toEqual(['a'])
    })
})

describe('a swap of a folder of the app for a link', () => {
    test('leaves no folder in the place it leads to', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/n.md': 'x', '.daemon/pages/p.md': PAGE })
        await swap(join(vault, '.daemon/pages'), join(vault, 'Private'))
        const made = during(i => {
            if (i % 2) writeKept(vault, PAGE_STATE, 'a.json', '{}', () => true)
            else createDaemonPage(vault, { slug: `p${i}` })
        })
        expect(made).toBeGreaterThan(0)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['n.md'])
    }, 15_000)

    test('a folder is made in the one that was judged, and none behind a link', () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/n.md': 'x' })
        makeKeptFolder(vault, PAGE_STATE)
        expect(lstatSync(join(vault, PAGE_STATE)).isDirectory()).toBe(true)
        linkAt(vault, '.daemon/pages', join(vault, 'Private'))
        makeKeptFolder(vault, PAGE_STATE)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['n.md'])
    })

    for (const at of ['.daemon/pages', '.daemon/pages/.triggers'])
        test(`sends no trigger through ${at}`, async () => {
            const vault = vaultWith({ '.settings': RULES, 'Private/a': 'mine', 'Private/.triggers/a': 'mine', '.daemon/pages/.triggers/x': '' })
            await swap(join(vault, at), join(vault, 'Private'))
            expect(during(() => writeKeptTrigger(vault, '.daemon/pages', 'a'))).toBeGreaterThan(0)
            expect(readdirSync(join(vault, 'Private')).sort()).toEqual(['.triggers', 'a'])
            for (const f of ['a', '.triggers/a']) expect(readFileSync(join(vault, 'Private', f), 'utf8')).toBe('mine')
        }, 15_000)

    test('leaves nothing outside the vault for an agent’s command that may not write there', async () => {
        const vault = vaultWith({ '.daemon/pages/x.md': PAGE })
        const outside = realpathSync(tempDir('outside-'))
        await swap(join(vault, '.daemon/pages'), outside)
        try {
            guardOutsideWrites({ vaults: [vault] })
            during(i => (i % 2 ? writeKept(vault, PAGE_STATE, 'a.json', '{}', () => true) : writeKeptTrigger(vault, '.daemon/pages', 'a')))
        } finally {
            unguardOutsideWrites()
        }
        expect(readdirSync(outside)).toEqual([])
    }, 15_000)

    test('an agent’s cron run replaces a link to a place outside', () => {
        const vault = vaultWith({ '.daemon/crons/x.md': '' })
        const outside = realpathSync(tempDir('outside-'))
        symlinkSync(outside, join(vault, '.daemon/crons/.triggers'))
        try {
            guardOutsideWrites({ vaults: [vault] })
            writeTrigger(join(vault, '.daemon/crons'), 'a')
        } finally {
            unguardOutsideWrites()
        }
        expect(readdirSync(outside)).toEqual([])
        expect(readdirSync(join(vault, '.daemon/crons/.triggers'))).toEqual(['a'])
    })

    test('a cron is triggered also while a link comes and goes', async () => {
        const vault = vaultWith({ '.daemon/crons/x.md': '' })
        const outside = realpathSync(tempDir('outside-'))
        const crons = join(vault, '.daemon/crons')
        await swap(join(crons, '.triggers'), outside)
        const failed = new Set<string>()
        for (const end = Date.now() + 2000; Date.now() < end; ) {
            try {
                writeTrigger(crons, 'a')
            } catch (e) {
                failed.add((e as { code?: string }).code === 'ECHANGED' ? 'ECHANGED' : String((e as Error).stack))
            }
        }
        expect([...failed].filter(c => c !== 'ECHANGED')).toEqual([])
        expect(readdirSync(outside)).toEqual([])
    }, 15_000)

    // macOS gives EINVAL for a new file in a folder that was taken away while the process stands in it
    for (const code of ['EINVAL', 'ENOENT'])
        test(`a trigger is tried again after ${code}, and an EINVAL that stays is told`, () => {
            const vault = vaultWith({ '.daemon/crons/x.md': '', '.daemon/pages/a.md': PAGE })
            const write = fs.writeFileSync
            const drops = [
                { drop: () => writeTrigger(join(vault, '.daemon/crons'), 'a'), at: '.daemon/crons/.triggers/a' },
                { drop: () => writeKeptTrigger(vault, '.daemon/pages', 'a'), at: '.daemon/pages/.triggers/a' },
            ]
            for (const { drop, at } of drops) {
                let left = 2
                const failing = spyOn(fs, 'writeFileSync').mockImplementation((...args) => {
                    if (left-- > 0) throw Object.assign(new Error(`${code}: open 'a'`), { code })
                    return write(...args)
                })
                try {
                    drop()
                    expect(existsSync(join(vault, at))).toBe(true)
                    left = Infinity
                    expect(drop).toThrow(code === 'EINVAL' ? 'EINVAL: open' : 'try again')
                } finally {
                    failing.mockRestore()
                }
            }
        })

    test('a cron’s trigger goes through no link in place of .triggers either', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/a': 'mine', '.daemon/crons/.triggers/x': '' })
        await swap(join(vault, '.daemon/crons/.triggers'), join(vault, 'Private'))
        expect(during(() => writeTrigger(join(vault, '.daemon/crons'), 'a'))).toBeGreaterThan(0)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a'])
        expect(readFileSync(join(vault, 'Private/a'), 'utf8')).toBe('mine')
    }, 15_000)
})

describe('a press', () => {
    test('drops its trigger in the vault, and in a folder the person keeps outside', () => {
        const vault = vaultWith({ '.daemon/pages/a.md': PAGE })
        resolvePage(vault, '.daemon/pages/a.md', 'go')
        expect(readFileSync(join(vault, '.daemon/pages/.triggers/a'), 'utf8')).toMatch(/^\d{4}-/)
        const mine = realpathSync(tempDir('mine-'))
        renameSync(join(vault, '.daemon/pages'), join(mine, 'pages'))
        linkAt(vault, '.daemon/pages', join(mine, 'pages'))
        writeFileSync(join(mine, 'pages/b.md'), PAGE)
        resolvePage(vault, '.daemon/pages/b.md', 'go')
        expect(existsSync(join(mine, 'pages/.triggers/b'))).toBe(true)
        expect(readPageState(vault, 'b')?.status).toBe('working')
    })

    test('of a button behind a link to notes is refused before anything is written', () => {
        const vault = vaultWith({ '.settings': `${RULES}daemon:\n  enabled: true\n`, 'Private/n.md': 'x', 'Open/b.md': '```button\nlabel: Go\nprompt: do it\n```\n' })
        linkAt(vault, '.daemon/buttons', join(vault, 'Private'))
        expect(() => pressButton(vault, { host: { kind: 'note', path: 'Open/b.md' }, body: 'label: Go\nprompt: do it', index: 0 })).toThrow('behind a link')
        expect(readdirSync(join(vault, 'Private'))).toEqual(['n.md'])
    })
})

describe('a link in place of the whole .daemon', () => {
    const files = { '.daemon/pages/diary.md': PAGE, '.daemon/crons/c.md': 'mine', '.daemon/memory/m.md': 'mine' }

    for (const [how, rules, at] of [
        ['the hidden .daemon of another vault', '.daemon: hidden', '.daemon'],
        ['a folder in a hidden one of another vault', 'Private: hidden', 'Private/brain'],
        ['a .daemon of which another vault hides the pages alone', '.daemon/pages: hidden', '.daemon'],
    ] as const)
        test(`that leads to ${how}: no page, no trigger and nothing for an agent`, async () => {
            const own = Object.fromEntries(Object.entries(files).map(([f, text]) => [f.replace('.daemon', at), text]))
            const other = vaultWith({ '.settings': `folderVisibility:\n  ${rules}\n`, ...own })
            const vault = vaultWith()
            register(vault, other)
            linkAt(vault, '.daemon', join(other, at))
            expect(isStrayLink(vault, '.daemon/pages')).toBe(true)
            expect(listDaemonPages(vault, 7)).toEqual([])
            expect(readPageFile(vault, 'diary')).toBeNull()
            expect(() => resolvePage(vault, '.daemon/pages/diary.md', 'go')).toThrow('page not found')
            expect(() => createDaemonPage(vault, { slug: 'new' })).toThrow('is a link to another folder')
            expect(readdirSync(join(other, at, 'pages'))).toEqual(['diary.md'])
            const denied = await buildDenyPaths(vault, 'chat')
            expect(isDeniedPath(denied, '.daemon/pages/diary.md')).toBe(true)
            expect(isDeniedPath(denied, join(other, at, 'pages/diary.md'))).toBe(true)
            if (rules.includes('pages')) return
            expect(isDeniedPath(denied, '.daemon/memory/m.md')).toBe(true)
            expect(() => runCron('c', join(vault, '.daemon'))).toThrow('is a link')
            expect(readdirSync(join(other, at, 'crons'))).toEqual(['c.md'])
            expect(lstatSync(join(vault, '.daemon')).isSymbolicLink()).toBe(true)
        })

    test('that leads to a folder this vault hides, or to one around it', () => {
        for (const [rules, to] of [
            ['Private: hidden', 'Private'],
            ['Work/pages: hidden\n  Work/crons: hidden', 'Work'],
        ] as const) {
            const vault = vaultWith({ '.settings': `folderVisibility:\n  ${rules}\n`, [`${to}/pages/diary.md`]: PAGE, [`${to}/crons/c.md`]: 'mine' })
            linkAt(vault, '.daemon', join(vault, to))
            expect(listDaemonPages(vault, 7)).toEqual([])
            for (const act of [() => runCron('c', join(vault, '.daemon')), () => deleteCron('c', join(vault, '.daemon'))]) expect(act).toThrow('is a link')
            expect(readdirSync(join(vault, to, 'crons'))).toEqual(['c.md'])
        }
    })

    test('a place in it is judged by itself, also when the .daemon is a folder again by then', () => {
        const other = vaultWith({ '.settings': RULES, 'Private/crons/c.md': 'mine' })
        const vault = vaultWith({ '.settings': RULES, 'Private/crons/c.md': 'mine', '.daemon/crons/c.md': 'x' })
        register(vault, other)
        expect(daemonPlaceKind(vault, join(vault, '.daemon/crons'))).toBe('own')
        for (const of of [vault, other]) expect(daemonPlaceKind(vault, join(of, 'Private/crons'))).toBe('stray')
    })

    test('that a script puts there meanwhile shows no page and takes no trigger', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/pages/diary.md': PAGE, 'Private/crons/diary.md': 'mine' })
        const vault = vaultWith({ '.daemon/pages/diary.md': PAGE.replace('body', 'own'), '.daemon/crons/diary.md': 'x' })
        register(vault, other)
        await swap(join(vault, '.daemon'), join(other, 'Private'))
        const read = new Set<string | undefined>()
        during(() => read.add(readPageFile(vault, 'diary')?.match(/own|body/)?.[0]))
        expect(read).not.toContain('body')
        during(() => runCron('diary', join(vault, '.daemon')))
        expect(readdirSync(join(other, 'Private/crons'))).toEqual(['diary.md'])
    }, 15_000)

    test('that leads to a folder of notes: one that hides itself is no page', () => {
        const hidden = '---\nvisibility: hidden\n---\nmine'
        const other = vaultWith({ 'pages/diary.md': hidden, 'pages/open.md': PAGE })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon', other)
        expect(readPageFile(vault, 'diary')).toBeNull()
        expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['open'])
    })

    test('that the person keeps elsewhere is still theirs, also hidden by its own name', async () => {
        for (const settings of ['', 'folderVisibility:\n  .daemon: hidden\n']) {
            const away = realpathSync(tempDir('away-'))
            const vault = vaultWith({ '.settings': settings })
            register(vault, vaultWith({ '.settings': RULES, 'Private/x.md': 'x' }))
            linkAt(vault, '.daemon', away)
            // a link to a file beside it makes it no folder of notes
            symlinkSync('b.md', join(away, 'a.md'))
            mkdirSync(join(away, 'pages'))
            mkdirSync(join(away, 'crons'))
            writeFileSync(join(away, 'pages/a.md'), PAGE)
            writeFileSync(join(away, 'crons/c.md'), '---\nschedule: 0 9 * * *\n---\nx')
            expect(listDaemonPages(vault, 7).map(p => p.slug)).toEqual(['a'])
            runCron('c', join(vault, '.daemon'))
            expect(readdirSync(join(away, 'crons/.triggers'))).toEqual(['c'])
            if (!settings) expect(await buildDenyPaths(vault, 'daemon')).toEqual([])
        }
    })

    test('while the rules of another vault cannot be read, no page is listed and the link stays', () => {
        const away = realpathSync(makeVault({ 'pages/a.md': PAGE }))
        const vault = vaultWith()
        register(vault, vaultWith({ '.settings': 'folderVisibility: [' }))
        linkAt(vault, '.daemon', away)
        expect(listDaemonPages(vault, 7)).toEqual([])
        expect(isKeptUnknown(vault, '.daemon/pages')).toBe(true)
        expect(lstatSync(join(vault, '.daemon')).isSymbolicLink()).toBe(true)
    })
})

describe('a link in place of .daemon/crons', () => {
    test('to notes: no cron is run, made or deleted there', () => {
        const other = vaultWith({ '.settings': RULES, 'Private/c.md': 'mine' })
        const vault = vaultWith({ '.settings': RULES, 'Private/c.md': 'mine', 'Open/c.md': 'mine' })
        register(vault, other)
        const home = join(vault, '.daemon')
        for (const to of [join(vault, 'Private'), join(vault, 'Open'), join(other, 'Private')]) {
            linkAt(vault, '.daemon/crons', to)
            const before = readdirSync(to)
            for (const act of [
                () => runCron('c', home),
                () => deleteCron('c', home),
                () => createCron('new', home),
                () => createCronFromTemplate('weekly-review', home),
                () => setCronEnabled('c', true, home),
                () => setCronEnabled('dream', true, home),
                () => writeTrigger(join(home, 'crons'), 'c'),
            ])
                expect(act).toThrow('.daemon/crons is a link to another folder')
            expect(migrateDreamSwitch(home, true)).toBe(false)
            expect(readdirSync(to)).toEqual(before)
        }
    })

    test('to a place a hidden link leads to as well, whichever rule comes first', () => {
        for (const rules of [
            ['Secret', '.daemon'],
            ['.daemon', 'Secret'],
        ]) {
            const away = realpathSync(makeVault({ 'c.md': 'mine' }))
            const vault = vaultWith({ '.settings': `folderVisibility:\n${rules.map(r => `  ${r}: hidden\n`).join('')}` })
            symlinkSync(away, join(vault, 'Secret'))
            linkAt(vault, '.daemon/crons', away)
            for (const act of [() => runCron('c', join(vault, '.daemon')), () => deleteCron('c', join(vault, '.daemon'))]) expect(act).toThrow('is a link')
            expect(readdirSync(away)).toEqual(['c.md'])
        }
    })

    test('to a folder the person keeps elsewhere: the trigger lands there, also with .daemon hidden', () => {
        for (const rules of ['', 'folderVisibility:\n  .daemon: hidden\n']) {
            const vault = vaultWith({ '.settings': rules })
            const mine = realpathSync(makeVault({ 'c.md': 'x' }))
            linkAt(vault, '.daemon/crons', mine)
            runCron('c', join(vault, '.daemon'))
            expect(readdirSync(join(mine, '.triggers'))).toEqual(['c'])
        }
    })

    test('that a script puts there meanwhile takes no trigger', async () => {
        const vault = vaultWith({ '.settings': RULES, 'Private/a.md': 'mine', '.daemon/crons/a.md': 'x' })
        await swap(join(vault, '.daemon/crons'), join(vault, 'Private'))
        expect(during(() => runCron('a', join(vault, '.daemon')))).toBeGreaterThan(0)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a.md'])
    }, 15_000)

    for (const who of ['the person', 'an agent'])
        test(`that a script puts there meanwhile has no note switched or deleted, and no cron made, for ${who}`, async () => {
            const note = '---\nenabled: false\n---\nmine'
            const vault = vaultWith({ '.settings': RULES, 'Private/a.md': note, 'Private/dream.txt': 'x', '.daemon/crons/a.md': 'x' })
            const home = join(vault, '.daemon')
            await swap(join(home, 'crons'), join(vault, 'Private'))
            const steps = [() => setCronEnabled('a', true, home), () => setCronEnabled('dream', true, home), () => createCron('new', home), () => deleteCron('new', home), () => deleteCron('a', home), () => createCron('a', home)]
            if (who === 'an agent') guardOutsideWrites({ vaults: [vault] })
            try {
                expect(during(i => steps[i % steps.length]!(), 4000)).toBeGreaterThan(0)
            } finally {
                unguardOutsideWrites()
            }
            expect(readdirSync(join(vault, 'Private')).sort()).toEqual(['a.md', 'dream.txt'])
            expect(readFileSync(join(vault, 'Private/a.md'), 'utf8')).toBe(note)
        }, 15_000)

    test('of another vault, kept where the person allowed writes, is open to an agent’s command', () => {
        const [mine, vault] = [vaultWith(), vaultWith()]
        const away = realpathSync(makeVault({ 'crons/c.md': '---\nenabled: false\n---\nx' }))
        linkAt(vault, '.daemon', away)
        guardOutsideWrites({ vaults: [mine, vault] })
        try {
            const act = () => setCronEnabled('c', true, join(vault, '.daemon'))
            expect(act).toThrow('is a link that leads outside the vault')
            allowAlways(vault, away, true)
            act()
            createCron('new', join(vault, '.daemon'))
            deleteCron('new', join(vault, '.daemon'))
        } finally {
            unguardOutsideWrites()
            rmSync(outsideWritesFile(), { force: true })
        }
        expect(readdirSync(join(away, 'crons'))).toEqual(['c.md'])
        expect(readFileSync(join(away, 'crons/c.md'), 'utf8')).toContain('enabled: true')
    })

    for (const who of ['the person', 'an agent'])
        test(`a cron kept elsewhere: no note is read or written by a link put on its way meanwhile, for ${who}`, async () => {
            const [note, cron] = ['---\nenabled: false\n---\nmine', '---\nenabled: false\n---\nx']
            const vault = vaultWith({ '.settings': RULES, 'Private/x.md': note, '.daemon/crons/a.md': 'x' })
            const away = realpathSync(makeVault({ 'foo/x.md': cron }))
            linkAt(vault, '.daemon/crons/x.md', join(away, 'foo/x.md'))
            await swap(join(away, 'foo'), join(vault, 'Private'))
            allowAlways(vault, away, true)
            if (who === 'an agent') guardOutsideWrites({ vaults: [vault] })
            try {
                expect(during(i => setCronEnabled('x', i % 2 === 0, join(vault, '.daemon')), 3000)).toBeGreaterThan(0)
            } finally {
                unguardOutsideWrites()
                rmSync(outsideWritesFile(), { force: true })
            }
            for (const s of swappers.splice(0)) {
                s.kill('SIGKILL')
                await s.exited
            }
            expect(readFileSync(join(vault, 'Private/x.md'), 'utf8')).toBe(note)
            const kept = ['foo/x.md', 'foo.aside/x.md'].map(p => join(away, p)).filter(p => existsSync(p) && realpathSync(p).startsWith(away))
            expect(kept.map(p => readFileSync(p, 'utf8').replace('true', 'false'))).toEqual([cron])
        }, 15_000)

    test('a cron that is a link by way of a process definition is not switched', () => {
        const mine = realpathSync(makeVault({ 'p.md': '---\nenabled: false\n---\nx' }))
        const vault = vaultWith({ '.daemon/crons/a.md': 'x' })
        linkAt(vault, '.daemon/processes/p.md', join(mine, 'p.md'))
        linkAt(vault, '.daemon/crons/x.md', '../processes/p.md')
        expect(() => setCronEnabled('x', true, join(vault, '.daemon'))).toThrow('is a link to another file')
        expect(readFileSync(join(mine, 'p.md'), 'utf8')).toContain('enabled: false')
    })
})

describe('any other link to what another vault hides', () => {
    test('is closed to an agent: a folder, a folder in it, a file, and what is made there later', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/deep/x.md': 'x', 'Private/y.md': '---\nvisibility: all\n---\nx', 'Private/s.txt': 'x', 'Chat/c.md': 'x', 'Open/k.md': 'x' })
        mkdirSync(join(other, 'Private/empty'))
        const vault = vaultWith()
        register(vault, other)
        symlinkSync(join(other, 'Private'), join(vault, 'A'))
        symlinkSync(join(other, 'Private/deep'), join(vault, 'B'))
        symlinkSync(join(other, 'Private/s.txt'), join(vault, 's.txt'))
        symlinkSync(join(other, 'Private/later.md'), join(vault, 'later.md'))
        symlinkSync(join(other, 'Chat'), join(vault, 'C'))
        symlinkSync(join(other, 'Open'), join(vault, 'O'))
        const daemon = await buildDenyPaths(vault, 'daemon')
        for (const p of ['A/deep/x.md', 'A/s.txt', 'B/x.md', 's.txt', 'later.md', 'C/c.md', join(other, 'Private/s.txt'), join(other, 'Private/later.md'), join(other, 'Private/deep/x.md')])
            expect(isDeniedPath(daemon, p), p).toBe(true)
        for (const p of ['A/y.md', 'O/k.md', 'Open/o.md']) expect(isDeniedPath(daemon, p), p).toBe(false)
        const chat = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(chat, 'C/c.md')).toBe(false)
        expect(isDeniedPath(chat, 'B/x.md')).toBe(true)
        // the folder itself, so that a note made later is closed too
        expect(closedPlaces(chat, vault)).toContain(join(other, 'Private/deep'))
        expect(absDenyPaths(chat)).toContain(join(other, 'Private/s.txt'))
    })

    test('is closed too where a walk of the vault passes by: the folders of git, of settings and of the runs', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', 'Open/own.md': '---\nvisibility: hidden\n---\nx' })
        const away = tempDir('away-')
        symlinkSync(join(other, 'Private'), join(away, 'in'))
        for (const [at, to, note] of [
            ['.git', join(other, 'Private'), '.git/s.md'],
            ['sub/.git', join(other, 'Private'), 'sub/.git/s.md'],
            ['sub/.settings', join(other, 'Private'), 'sub/.settings/s.md'],
            ['.daemon/logs/runs', join(other, 'Private'), '.daemon/logs/runs/s.md'],
            ['.daemon/state', join(other, 'Private'), '.daemon/state/s.md'],
            ['.git', away, '.git/in/s.md'],
            ['.git', other, '.git/Private/s.md'],
            ['.git/hooks/in', join(other, 'Private'), '.git/hooks/in/s.md'],
            ['.git/hooks/s', join(other, 'Private/s.md'), '.git/hooks/s'],
            [`.git/objects/ab/${'0'.repeat(38)}`, join(other, 'Private/s.md'), `.git/objects/ab/${'0'.repeat(38)}`],
            ['.git/later', join(other, 'Private/later.md'), '.git/later'],
            ['.git/hooks/in', join(other, 'Open'), '.git/hooks/in/own.md'],
            ['.git/hooks/own', join(other, 'Open/own.md'), '.git/hooks/own'],
            ['.daemon/state', join(other, 'Open'), '.daemon/state/own.md'],
            ['.daemon/state/in', join(other, 'Private'), '.daemon/state/in/s.md'],
        ] as const) {
            const vault = vaultWith()
            register(vault, other)
            linkAt(vault, at, to)
            const denied = await buildDenyPaths(vault, 'chat')
            expect(isDeniedPath(denied, note), note).toBe(true)
            expect(isDeniedPath(denied, 'Open/o.md')).toBe(false)
        }
    })

    test('a link there by way of a folder that is not made yet, or of a name that is no text', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x' })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.git/x', `${other}/none/../Private`)
        const denied = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(denied, '.git/x/s.md')).toBe(true)
        writeFileSync(join(other, 'file'), 'x')
        symlinkSync('round', join(other, 'round'))
        writeFileSync(join(other, 'own.md'), '---\nvisibility: hidden\n---\nx')
        for (const way of ['file/in/../../Private/s.md', 'none/../own.md', 'file/in/../../own.md']) {
            rmSync(join(vault, '.git/x'))
            symlinkSync(`${other}/${way}`, join(vault, '.git/x'))
            expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), '.git/x'), way).toBe(true)
        }
        symlinkSync('Private/s.md', join(other, 'ls.md'))
        symlinkSync('Private', join(other, 'lnk'))
        for (const way of ['round/../Private/s.md', 'none/../round/../ls.md', 'file/../round/../ls.md', 'none/../round/../lnk/s.md', 'file/../round/in/../../lnk/later.md']) {
            rmSync(join(vault, '.git/x'))
            symlinkSync(`${other}/${way}`, join(vault, '.git/x'))
            await expect(buildDenyPaths(vault, 'chat'), way).rejects.toThrow('too many links')
        }
        rmSync(join(vault, '.git/x'))
        symlinkSync('x', join(vault, '.git/x'))
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        if (process.platform !== 'linux') return
        const odd = Buffer.concat([Buffer.from(`${realpathSync(tempDir('odd-'))}/`), Buffer.from([0xff])])
        mkdirSync(odd)
        symlinkSync(join(other, 'Private/s.md'), Buffer.concat([odd, Buffer.from('/l')]))
        rmSync(join(vault, '.git/x'))
        symlinkSync(Buffer.concat([odd, Buffer.from('/l')]), join(vault, '.git/x'))
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), '.git/x')).toBe(true)
        rmSync(join(vault, '.git/x'))
        // as git names the folder of a branch
        const branch = Buffer.concat([Buffer.from(join(vault, '.git/')), Buffer.from([0xff])])
        mkdirSync(branch)
        writeFileSync(Buffer.concat([branch, Buffer.from('/main')]), 'x')
        writeFileSync(join(vault, '.git/\uFFFD'), 'x')
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        symlinkSync(join(other, 'Private'), Buffer.concat([branch, Buffer.from('/l')]))
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), join(other, 'Private/s.md'))).toBe(true)
        rmSync(branch, { recursive: true })
        symlinkSync(join(other, 'Private'), branch)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), join(other, 'Private/s.md'))).toBe(true)
    })

    test('a link there to a folder that holds the vault too closes what is hidden in it, and nothing else', async () => {
        const top = realpathSync(tempDir('around-'))
        const vault = join(top, 'in/vault')
        const other = join(top, 'other')
        for (const [path, text] of [[join(vault, 'a.md'), 'x'], [join(vault, 'Secret/s.md'), '---\nvisibility: hidden\n---\nx'], [join(other, 'Private/s.md'), 'x'], [join(other, 'Open/o.md'), 'x']] as const) {
            mkdirSync(dirname(path), { recursive: true })
            writeFileSync(path, text)
        }
        register(vault, other)
        for (const to of [top, '/', '../../..']) {
            writeFileSync(join(other, '.settings'), '')
            rmSync(join(vault, 'Secret/.git'), { force: true })
            symlinkSync(to, join(vault, 'Secret/.git'))
            const open = await buildDenyPaths(vault, 'chat')
            expect(open.map(e => e.rel), to).toEqual(['Secret/s.md'])
            expect(await changedElsewhere(open)).toBe(false)
            writeFileSync(join(other, '.settings'), RULES)
            expect(await changedElsewhere(open), to).toBe(true)
            const denied = await buildDenyPaths(vault, 'chat')
            const at = to === '/' ? `Secret/.git${top}` : 'Secret/.git'
            for (const p of [`${at}/other/Private/s.md`, join(other, 'Private/later.md')]) expect(isDeniedPath(denied, p), `${to} ${p}`).toBe(true)
            for (const p of [`${at}/other/Open/o.md`, `${at}/in/vault/a.md`, 'a.md', join(other, 'Open/o.md')]) expect(isDeniedPath(denied, p), `${to} ${p}`).toBe(false)
            expect(closedPlaces(denied, vault).some(p => vault.startsWith(p))).toBe(false)
            writeFileSync(join(other, '.settings'), 'folderVisibility: [')
            await expect(buildDenyPaths(vault, 'chat')).rejects.toThrow('cannot look into')
        }
    })

    test('through such a link, what a hidden folder leads to is closed as well, and the vault never', async () => {
        const base = realpathSync(tempDir('around-'))
        const top = join(base, 'top')
        const vault = join(top, 'in/vault')
        const files = ['top/in/vault/a.md', 'top/in/vault/.git/x', 'top/in/sib.md', 'top/in/d/sib.md', 'top/other/Real/s.md', 'top/away/s.md', 'top/file/s.md', 'top/file/o.md', 'out/s.md', 'far/Private/s.md', 'far/o.md']
        for (const path of files) {
            mkdirSync(dirname(join(base, path)), { recursive: true })
            writeFileSync(join(base, path), 'x')
        }
        const other = join(top, 'other')
        symlinkSync(join(base, 'out'), join(other, 'Linked'))
        symlinkSync(join(top, 'away'), join(other, 'Real/away'))
        symlinkSync(join(top, 'file/s.md'), join(other, 'Real/one.md'))
        symlinkSync(join(base, 'far'), join(top, 'far'))
        symlinkSync(top, join(other, 'Up'))
        // beside the vault, back to it and around it
        symlinkSync(vault, join(top, 'in/current'))
        symlinkSync(top, join(top, 'in/up'))
        symlinkSync(join(vault, 'a.md'), join(top, 'in/a'))
        const rules = (at: string, ...folders: string[]) => writeFileSync(join(at, '.settings'), `folderVisibility:\n${folders.map(f => `  ${f}: hidden\n`).join('')}`)
        rules(join(base, 'far'), 'Private')
        const listed = async (at: string) => {
            rmSync(join(vault, '.daemon'), { recursive: true, force: true })
            rmSync(join(vault, '.git'), { recursive: true, force: true })
            linkAt(vault, at, top)
            const denied = await buildDenyPaths(vault, 'chat')
            expect(isDeniedPath(denied, 'a.md'), at).toBe(false)
            for (const p of [...closedPlaces(denied, vault), ...sandboxDenyRead(denied, vault)]) expect(`${vault}/a.md`.startsWith(`${p}/`), `${at} ${p}`).toBe(false)
            return denied
        }
        for (const at of ['.git', '.git/x', '.daemon/state', '.daemon/logs/runs']) {
            register(vault, other, join(base, 'far'))
            rules(other, 'Real', 'Linked')
            const denied = await listed(at)
            for (const p of ['top/other/Real/s.md', 'top/away/s.md', 'top/file/s.md', 'out/s.md', 'far/Private/s.md']) expect(isDeniedPath(denied, join(base, p)), `${at} ${p}`).toBe(true)
            for (const p of ['top/in/sib.md', 'top/file/o.md', 'far/o.md']) expect(isDeniedPath(denied, join(base, p)), `${at} ${p}`).toBe(false)
            // the vault itself is in what another one hides, by its name or by a link
            register(vault, top)
            rules(top, 'in')
            const around = await listed(at)
            for (const p of ['top/in/sib.md', 'top/in/d/sib.md']) expect(isDeniedPath(around, join(base, p)), `${at} ${p}`).toBe(true)
            expect(isDeniedPath(around, join(base, 'top/away/s.md'))).toBe(false)
            for (const root of [join(top, 'in/current'), join(top, 'in/up/in/vault')]) {
                const denied = await buildDenyPaths(root, 'chat')
                expect(isDeniedPath(denied, join(root, 'a.md')), root).toBe(false)
                expect(isDeniedPath(denied, join(top, 'in/sib.md')), root).toBe(true)
            }
            for (const p of sandboxDenyRead(around, vault)) expect(`${vault}/a.md`.startsWith(existsSync(p) ? realpathSync(p) : p), `${at} ${p}`).toBe(false)
            rmSync(join(top, '.settings'))
            register(vault, other)
            rules(other, 'Up')
            expect(isDeniedPath(await listed(at), join(base, 'top/in/sib.md')), at).toBe(true)
        }
    })

    // root opens every folder
    const asUser = test.skipIf(process.getuid?.() === 0)

    asUser('a folder shut there makes the list refuse, since a script can open it again', async () => {
        const vault = vaultWith({ '.git/hooks/in/x': 'x' })
        const shut = join(vault, '.git/hooks/in')
        try {
            for (const mode of [0o000, 0o600]) {
                chmodSync(shut, mode)
                await expect(buildDenyPaths(vault, 'chat')).rejects.toThrow('cannot look into')
            }
        } finally {
            chmodSync(shut, 0o700)
        }
    })

    asUser('the folders of the daemon\'s state are closed by themselves when shut', async () => {
        const vault = vaultWith({ '.daemon/state/x': 'x', '.daemon/logs/runs/r.json': 'x' })
        const folders = ['.daemon/state', '.daemon/logs/runs']
        try {
            for (const f of folders) chmodSync(join(vault, f), 0o000)
            const denied = await buildDenyPaths(vault, 'chat')
            for (const f of folders) expect(isDeniedPath(denied, `${f}/later`), f).toBe(true)
            expect(isDeniedPath(denied, 'a.md')).toBe(false)
        } finally {
            for (const f of folders) chmodSync(join(vault, f), 0o700)
        }
    })

    for (const [what, links, note] of [
        ['a link to a note', { '.git/hooks/in/l': 'Private/s.md' }, '.git/hooks/in/l'],
        ['a link to a note not made yet', { '.git/hooks/in/l': 'Private/later.md' }, '.git/hooks/in/l'],
        ['a link to such a link', { '.git/hooks/in/l': 'Private/s.md', '.git/x': '../hooks/in/l' }, '.git/x'],
        ['a link that goes up from such a link', { '.git/hooks/in/l': 'Private/deep', '.git/x': '../hooks/in/l/../s.md' }, '.git/x'],
        ['a link that goes up from such a link to a note not made yet', { '.git/hooks/in/l': 'Private/deep', '.git/x': '../hooks/in/l/../later.md' }, '.git/x'],
        ['a link that goes far up from such a link', { '.git/hooks/in/l': 'd/d/d/d/d/d/d/d/d/d/d/d', '.git/x': `../hooks/in/l/${'../'.repeat(12)}root/s.md` }, '.git/x'],
        ['a link through such a link to a note not made yet', { '.git/hooks/in/l': 'Private', '.git/x': '../hooks/in/l/later.md' }, '.git/x'],
    ] as [string, Record<string, string>, string][])
        asUser(`a folder that a script shuts and opens over and over: no list leaves out ${what}`, async () => {
            const other = vaultWith({ '.settings': RULES, 'Private/s.md': 'x', 'Private/deep/d.md': 'x', 'd/d/d/d/d/d/d/d/d/d/d/d/o.md': 'x' })
            symlinkSync(join(other, 'Private'), join(other, 'root'))
            const vault = vaultWith()
            register(vault, other)
            for (const [at, to] of Object.entries(links)) linkAt(vault, at, to.startsWith('../') ? to.slice(3) : join(other, to))
            const shut = join(vault, '.git/hooks/in')
            const script = `const { chmodSync } = require('node:fs'); console.log('ready'); for (;;) for (const mode of [0, 0o600, 0o700, 0o700]) { chmodSync(${JSON.stringify(shut)}, mode); for (const end = performance.now() + Math.random() * 0.2; performance.now() < end; ); }`
            const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe' })
            swappers.push(child)
            await child.stdout.getReader().read()
            const seen = { denied: 0, missed: 0, refused: 0 }
            for (const end = Date.now() + 1500; Date.now() < end; ) {
                const list = await buildDenyPaths(vault, 'chat').catch(() => null)
                seen[list === null ? 'refused' : isDeniedPath(list, note) ? 'denied' : 'missed']++
            }
            child.kill('SIGKILL')
            await child.exited
            chmodSync(shut, 0o700)
            expect(seen.missed).toBe(0)
            expect(seen.denied).toBeGreaterThan(0)
        }, 15_000)

    test('an ordinary folder of git closes nothing, one kept elsewhere included', async () => {
        const vault = vaultWith({ '.git/hooks/pre-commit': 'x' })
        register(vault, vaultWith({ '.settings': RULES, 'Private/s.md': 'x' }))
        symlinkSync(tempDir('hooks-'), join(vault, '.git/hooks/shared'))
        linkAt(vault, 'sub/.git', realpathSync(makeVault({ HEAD: 'x', 'objects/ab/c': 'x' })))
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
    })

    test('a link to one file is closed when a file of the same name beside it hides itself', async () => {
        const other = vaultWith({ 'Notes/x.md': '---\nvisibility: hidden\n---\nx', 'Notes/x.txt': 'x', 'Notes/y.txt': 'x' })
        const vault = vaultWith()
        register(vault, other)
        symlinkSync(join(other, 'Notes/x.txt'), join(vault, 'x.txt'))
        symlinkSync(join(other, 'Notes/y.txt'), join(vault, 'y.txt'))
        // a folder of that name is no such file
        mkdirSync(join(other, 'Notes/y'))
        const denied = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(denied, 'x.txt')).toBe(true)
        expect(isDeniedPath(denied, 'y.txt')).toBe(false)
    })

    test('takes no new note from an agent, also where one of its notes is shown', async () => {
        const other = vaultWith({ '.settings': RULES, 'Private/y.md': '---\nvisibility: all\n---\nx' })
        const vault = vaultWith()
        register(vault, other)
        symlinkSync(join(other, 'Private'), join(vault, 'A'))
        symlinkSync(join(other, 'Open'), join(vault, 'O'))
        const isRestricted = await folderRestricted(vault, 'chat')
        expect(['A', 'A/deep', 'O', 'Open'].map(isRestricted)).toEqual([true, true, false, false])
        const isClosed = await closedPlaceCheck(vault, 'chat')
        const at = ['Private/new.md', 'Private/deep/new.md', 'Private/y.md', 'Open/new.md'].map(p => join(other, p))
        expect(at.map(p => isClosed(p))).toEqual([true, true, false, false])
    })

    test('memory kept in another vault goes by a rule set there at once', async () => {
        const other = vaultWith({ 'Notes/m.md': '---\nname: m\n---\nmine' })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon/memory', join(other, 'Notes'))
        const names = async () => (await loadShownNotes(join(vault, '.daemon/memory'), 'chat')).map(n => n.name)
        expect(await names()).toEqual(['m'])
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Notes: hidden\n')
        expect(await names()).toEqual([])
    })

    test('an empty hidden folder counts, and one the other vault shows does not', async () => {
        const other = vaultWith({ '.settings': RULES })
        mkdirSync(join(other, 'Private'))
        const vault = vaultWith()
        register(vault, other)
        symlinkSync(join(other, 'Private'), join(vault, 'A'))
        const entries = await buildDenyPaths(vault, 'chat')
        expect(hidesAnything(entries)).toBe(true)
        expect(unseenForms(entries)).toContain(join(other, 'Private'))
        writeFileSync(join(other, '.settings'), '')
        expect(hidesAnything(await buildDenyPaths(vault, 'chat'))).toBe(false)
    })

    test('a list says when the rules of the other vault changed what it closes, and only then', async () => {
        const other = vaultWith({ 'Notes/x.md': 'x', 'Else/x.md': 'x' })
        const vault = vaultWith()
        const plain = vaultWith()
        register(vault, plain, other)
        symlinkSync(join(other, 'Notes'), join(vault, 'N'))
        const [open, unlinked] = [await buildDenyPaths(vault, 'chat'), await buildDenyPaths(plain, 'chat')]
        const rule = (text: string) => writeFileSync(join(other, '.settings'), text)
        rule('folderVisibility:\n  Else: hidden\n')
        expect(await changedElsewhere(open)).toBe(false)
        rule('folderVisibility: [')
        expect(await changedElsewhere(open)).toBe(false)
        rule('folderVisibility:\n  Notes: chat-only\n')
        expect(await changedElsewhere(open)).toBe(false)
        rule('folderVisibility:\n  Notes: hidden\n')
        expect(await changedElsewhere(open)).toBe(true)
        expect(await changedElsewhere(unlinked)).toBe(false)
        const shut = await buildDenyPaths(vault, 'chat')
        expect(await changedElsewhere(shut)).toBe(false)
        rule('')
        expect(await changedElsewhere(shut)).toBe(true)
    })

    test('a request of an open chat goes by the changed rules', async () => {
        const other = vaultWith({ 'Notes/x.md': 'x' })
        const vault = vaultWith()
        register(vault, other)
        symlinkSync(join(other, 'Notes'), join(vault, 'N'))
        const { denyEntriesForRequest } = createDenyEntries({ vault, requestChannel: () => 'chat', version: () => 1, forget() {} })
        const ask = () => denyEntriesForRequest(new Request('http://localhost/'))
        const before = await ask()
        expect(before).toEqual([])
        expect(await ask()).toBe(before)
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Notes: hidden\n')
        const [one, two] = await Promise.all([ask(), ask()])
        expect(isDeniedPath(one, 'N/x.md')).toBe(true)
        expect(two).toBe(one)
        writeFileSync(join(other, '.settings'), '')
        expect(await ask()).toEqual([])
    })
})

describe('a folder of the daemon that leads elsewhere, for the person\'s own commands', () => {
    const CRON = '---\nschedule: 0 9 * * *\nenabled: false\n---\nx'
    afterEach(() => rmSync(outsideWritesFile(), { force: true }))

    test('crons in another folder of the vault, or a hidden one outside it, work after a yes', () => {
        const other = vaultWith({ '.settings': RULES, 'Private/c.md': CRON })
        const vault = vaultWith({ 'Crons/c.md': CRON })
        register(vault, other)
        const home = join(vault, '.daemon')
        for (const to of [join(vault, 'Crons'), join(other, 'Private')]) {
            linkAt(vault, '.daemon/crons', to)
            expect(() => runCron('c', home)).toThrow('is a link')
            allowAlways(vault, to, true)
            runCron('c', home)
            setCronEnabled('c', true, home)
            createCron('new', home)
            deleteCron('new', home)
            expect(readdirSync(to).sort()).toEqual(['.triggers', 'c.md'])
            expect(readFileSync(join(to, 'c.md'), 'utf8')).toContain('enabled: true')
        }
        // a yes given before the folder was hidden counts no longer
        linkAt(vault, '.daemon/crons', join(vault, 'Crons'))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Crons: hidden\n')
        expect(() => deleteCron('c', home)).toThrow('is a link')
    })

    test('no yes opens the process definitions of a vault', () => {
        const other = vaultWith({ '.daemon/processes/c.md': CRON })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon/crons', join(other, '.daemon/processes'))
        allowAlways(vault, join(other, '.daemon/processes'), true)
        expect(() => deleteCron('c', join(vault, '.daemon'))).toThrow('is a link')
        expect(readdirSync(join(other, '.daemon/processes'))).toEqual(['c.md'])
    })

    test('with .daemon a link to notes, a note that hides itself is no cron and no process', () => {
        const note = '---\nvisibility: hidden\n---\nmine'
        const own = '---\nvisibility: hidden\nschedule: 0 9 * * *\n---\nx'
        const vault = vaultWith({ 'Brain/crons/diary.md': note, 'Brain/crons/c.md': CRON, 'Brain/crons/own.md': own, 'Brain/processes/diary.md': note, 'Brain/processes/p.md': '---\ncommand: ls\n---\n' })
        linkAt(vault, '.daemon', join(vault, 'Brain'))
        const home = join(vault, '.daemon')
        for (const act of [() => deleteCron('diary', home), () => setCronEnabled('diary', true, home), () => deleteProcess('diary', home), () => setProcessEnabled('diary', false, home)])
            expect(act).toThrow('a note that hides itself')
        guardOutsideWrites({ vaults: [vault] })
        try {
            expect(() => deleteCron('diary', home)).toThrow('Cron "diary" not found')
        } finally {
            unguardOutsideWrites()
        }
        for (const at of ['crons', 'processes']) expect(readFileSync(join(vault, 'Brain', at, 'diary.md'), 'utf8')).toBe(note)
        for (const name of ['c', 'own']) deleteCron(name, home)
        deleteProcess('p', home)
        expect(readdirSync(join(vault, 'Brain/crons'))).toEqual(['diary.md'])
    })

    test('a yes to a folder around the vault, or around a hidden folder, opens neither to them', () => {
        const top = realpathSync(tempDir('bismuth-around-'))
        const [mine, work] = ['mine', 'work'].map(name => join(top, name)) as [string, string]
        for (const [vault, rel] of [[mine, 'Notes/c.md'], [work, 'Private/c.md'], [work, 'Open/c.md']] as const) {
            mkdirSync(dirname(join(vault, rel)), { recursive: true })
            writeFileSync(join(vault, rel), CRON)
        }
        // a hidden file at its top makes the vault itself no hidden folder
        writeFileSync(join(work, 'diary.md'), 'mine')
        writeFileSync(join(work, '.settings'), `${RULES}  diary.md: hidden\n`)
        writeFileSync(join(mine, '.settings'), '')
        register(mine, work)
        allowAlways(mine, top, true)
        allowAlways(mine, work, true)
        const home = join(mine, '.daemon')
        for (const to of [join(mine, 'Notes'), join(work, 'Private')]) {
            linkAt(mine, '.daemon/crons', to)
            expect(isDaemonFolder(mine, join(home, 'crons'))).toBe(false)
            for (const act of [() => setCronEnabled('c', true, home), () => deleteCron('c', home), () => runCron('c', home)]) expect(act, to).toThrow('is a link')
            expect(readdirSync(to)).toEqual(['c.md'])
            expect(readFileSync(join(to, 'c.md'), 'utf8')).toBe(CRON)
        }
        // no command that would open a hidden folder is advised
        expect(() => deleteCron('c', home)).not.toThrow('link-writes')
        // an open folder that it covers is what it was given for, and one given to the hidden folder itself counts
        linkAt(mine, '.daemon/crons', join(work, 'Open'))
        expect(isDaemonFolder(mine, join(home, 'crons'))).toBe(true)
        linkAt(mine, '.daemon/crons', join(work, 'Private'))
        allowAlways(mine, join(work, 'Private'), true)
        expect(isDaemonFolder(mine, join(home, 'crons'))).toBe(true)
        setCronEnabled('c', true, home)
        // also for a folder in it, and through half a save
        mkdirSync(join(work, 'Private/sub'))
        linkAt(mine, '.daemon/crons', join(work, 'Private/sub'))
        for (const rules of [RULES, 'folderVisibility:\n  Private: [\n']) {
            writeFileSync(join(work, '.settings'), rules)
            expect(isDaemonFolder(mine, join(home, 'crons')), rules).toBe(true)
        }
    })

    test('a cron that names no valid YAML is one all the same, and a hidden note shows an agent no name', () => {
        const cron = '---\nname: check visibility\nschedule: */5 * * * *\n---\nx'
        const vault = vaultWith({ 'Brain/crons/c.md': cron, 'Brain/crons/my-diary.md': '---\nname: d\nvisibility: hidden\nmeeting:\n  schedule: tuesdays\n---\nmine' })
        linkAt(vault, '.daemon', join(vault, 'Brain'))
        const home = join(vault, '.daemon')
        setCronEnabled('c', false, home)
        deleteCron('c', home)
        guardOutsideWrites({ vaults: [vault] })
        try {
            for (const act of [() => deleteCron('d', home), () => setCronEnabled('d', true, home)]) expect(act).toThrow(/^Cron "d" not found$/)
        } finally {
            unguardOutsideWrites()
        }
    })

    test('while the rules of another vault cannot be read, a process command says so and not to remove the link', () => {
        const other = vaultWith({ '.settings': 'folderVisibility: [' })
        const vault = vaultWith()
        register(vault, other)
        linkAt(vault, '.daemon', realpathSync(makeVault({ 'processes/p.md': '---\ncommand: ls\n---\n' })))
        expect(() => deleteProcess('p', join(vault, '.daemon'))).toThrow('cannot be read')
        linkAt(vault, '.daemon', join(vault, 'Open'))
        mkdirSync(join(vault, 'Open/processes'))
        writeFileSync(join(vault, 'Open/processes/p.md'), '---\ncommand: ls\n---\n')
        expect(() => deleteProcess('p', join(vault, '.daemon'))).toThrow('cannot be read')
        rmSync(join(vault, '.daemon'))
        linkAt(vault, '.daemon/crons', join(vault, 'Open'))
        expect(() => deleteCron('o', join(vault, '.daemon'))).toThrow('cannot be read')
        linkAt(vault, '.daemon', join(vault, 'Open'))
        writeFileSync(join(other, '.settings'), '')
        deleteProcess('p', join(vault, '.daemon'))
    })

    test('no process is made, switched or deleted in a hidden folder, and all of it in another one of the vault', () => {
        const text = '---\ncommand: ls\n---\n'
        for (const [at, to] of [['.daemon', 'Private'], ['.daemon/processes', 'Private/processes']] as const) {
            const vault = vaultWith({ '.settings': RULES, 'Private/processes/p.md': text, 'Open/processes/p.md': text })
            linkAt(vault, at, join(vault, to))
            const home = join(vault, '.daemon')
            for (const act of [() => createProcess('new', home), () => setProcessEnabled('p', false, home), () => deleteProcess('p', home), () => writeTrigger(join(home, 'processes'), 'p')])
                expect(act, to).toThrow('.daemon/processes is a link to another folder')
            const kept = at === '.daemon' ? join(vault, to, 'processes') : join(vault, to)
            expect(readdirSync(kept)).toEqual(['p.md'])
            expect(readFileSync(join(kept, 'p.md'), 'utf8')).toBe(text)
        }
        // no script can have made this link
        const vault = vaultWith({ '.settings': RULES, 'Open/processes/p.md': text })
        linkAt(vault, '.daemon/processes', join(vault, 'Open/processes'))
        const home = join(vault, '.daemon')
        expect(isDaemonFolder(vault, join(home, 'processes'))).toBe(true)
        setProcessEnabled('p', false, home)
        createProcess('new', home)
        deleteProcess('p', home)
        expect(readdirSync(join(vault, 'Open/processes')).sort()).toEqual(['.triggers', 'new.md'])
    })

    test('a process kept outside the vault is still switched and deleted there', () => {
        const vault = vaultWith()
        const away = realpathSync(makeVault({ 'p.md': '---\ncommand: ls\n---\n' }))
        linkAt(vault, '.daemon/processes', away)
        setProcessEnabled('p', false, join(vault, '.daemon'))
        expect(readFileSync(join(away, 'p.md'), 'utf8')).toContain('enabled: false')
        createProcess('new', join(vault, '.daemon'))
        deleteProcess('p', join(vault, '.daemon'))
        expect(readdirSync(away).sort()).toEqual(['.triggers', 'new.md'])
    })

    test('that a script swaps meanwhile has no hidden file switched or deleted by a process command', async () => {
        const text = '---\ncommand: ls\nenabled: true\n---\nmine'
        const vault = vaultWith({ '.settings': RULES, 'Private/a.md': text, '.daemon/processes/a.md': 'x' })
        const home = join(vault, '.daemon')
        await swap(join(home, 'processes'), join(vault, 'Private'))
        const steps = [() => setProcessEnabled('a', false, home), () => createProcess('new', home), () => deleteProcess('new', home), () => deleteProcess('a', home), () => createProcess('a', home)]
        expect(during(i => steps[i % steps.length]!(), 3000)).toBeGreaterThan(0)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a.md'])
        expect(readFileSync(join(vault, 'Private/a.md'), 'utf8')).toBe(text)
    }, 15_000)
})

describe('full auto and a .daemon/crons that is a link to a folder of the vault', () => {
    const STOCK = '---\nname: dream\n---\nbody\n'
    const autoVault = () => {
        const vault = vaultWith({ '.settings': 'agents:\n  fullAuto: true\ndaemon:\n  dream: true\n', 'Crons/dream.md': STOCK, 'Private/dream.md': STOCK })
        register(vault)
        linkAt(vault, '.daemon/crons', join(vault, 'Crons'))
        return vault
    }

    test('the old dream setting is carried over, as the daemon runs the crons there', async () => {
        const vault = autoVault()
        setFullAuto(vault, true)
        try {
            await reconcileSettings(vault)
            expect(readFileSync(join(vault, 'Crons/dream.md'), 'utf8')).toBe(withEnabled(STOCK, true))
            expect(readFileSync(join(vault, '.settings'), 'utf8')).not.toContain('dream')
            // with no file of it yet, the choice waits there
            rmSync(join(vault, 'Crons/dream.md'))
            expect(migrateDreamSwitch(join(vault, '.daemon'), true)).toBe(true)
            expect(pendingEnabled(join(vault, '.daemon'), 'dream')).toBe(true)
        } finally {
            setFullAuto(vault, false)
        }
    })

    test('so it is after a yes to the folder, and a dream.md there that is a link to a note stays as it is', () => {
        const vault = autoVault()
        try {
            allowAlways(vault, join(vault, 'Crons'), true)
            expect(migrateDreamSwitch(join(vault, '.daemon'), true)).toBe(true)
            expect(readFileSync(join(vault, 'Crons/dream.md'), 'utf8')).toBe(withEnabled(STOCK, true))
            linkAt(vault, 'Crons/dream.md', join(vault, 'Open/o.md'))
            expect(migrateDreamSwitch(join(vault, '.daemon'), true)).toBe(false)
            expect(readFileSync(join(vault, 'Open/o.md'), 'utf8')).toBe('x')
        } finally {
            rmSync(outsideWritesFile(), { force: true })
        }
    })

    test('a dream.md that hides itself, or a folder that is gone, keeps nobody from the settings', async () => {
        const vault = autoVault()
        setFullAuto(vault, true)
        try {
            const mine = '---\nvisibility: hidden\n---\nmine\n'
            writeFileSync(join(vault, 'Crons/dream.md'), mine)
            await setSettingInFile(vault, ['editor', 'spellcheck'], false)
            expect(readFileSync(join(vault, 'Crons/dream.md'), 'utf8')).toBe(mine)
            rmSync(join(vault, 'Crons'), { recursive: true })
            writeFileSync(join(vault, '.settings'), 'agents:\n  fullAuto: true\ndaemon:\n  dream: true\n')
            await reconcileSettings(vault)
            // the choice waits in the settings until the crons can have it
            expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('dream: true')
            expect(await reconcileSettings(vault)).toBe(false)
            mkdirSync(join(vault, 'Crons'))
            writeFileSync(join(vault, 'Crons/dream.md'), STOCK)
            await reconcileSettings(vault)
            expect(readFileSync(join(vault, 'Crons/dream.md'), 'utf8')).toBe(withEnabled(STOCK, true))
            expect(readFileSync(join(vault, '.settings'), 'utf8')).not.toContain('dream')
        } finally {
            setFullAuto(vault, false)
        }
    })

    test('not where the link leads to the whole vault', () => {
        const vault = autoVault()
        writeFileSync(join(vault, 'dream.md'), 'I dreamt')
        writeFileSync(join(vault, 'todo.md'), 'mine')
        setFullAuto(vault, true)
        try {
            linkAt(vault, '.daemon/crons', vault)
            expect(migrateDreamSwitch(join(vault, '.daemon'), true)).toBe(false)
            expect(() => deleteCron('todo', join(vault, '.daemon'))).toThrow('is a link to another folder')
            expect(readFileSync(join(vault, 'dream.md'), 'utf8')).toBe('I dreamt')
        } finally {
            setFullAuto(vault, false)
        }
    })

    test('while the folder takes a yes, the choice stays in the settings and is no key to clean up', async () => {
        const vault = autoVault()
        await reconcileSettings(vault)
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('dream: true')
        expect(retiredKeysPresent(vault)).toEqual([])
        try {
            allowAlways(vault, join(vault, 'Crons'), true)
            expect(retiredKeysPresent(vault)).toEqual(['daemon.dream'])
            await reconcileSettings(vault)
            expect(readFileSync(join(vault, 'Crons/dream.md'), 'utf8')).toBe(withEnabled(STOCK, true))
            expect(retiredKeysPresent(vault)).toEqual([])
        } finally {
            rmSync(outsideWritesFile(), { force: true })
        }
    })

    test('not into a hidden folder, one that keeps processes, for an agent, or while the person did not turn it on', () => {
        const vault = autoVault()
        const home = join(vault, '.daemon')
        const isUntouched = (at: string) => {
            expect(migrateDreamSwitch(home, true)).toBe(false)
            expect(readFileSync(join(vault, at, 'dream.md'), 'utf8')).toBe(STOCK)
        }
        isUntouched('Crons') // the setting is there, but not noted on this computer
        setFullAuto(vault, true)
        try {
            guardOutsideWrites({ vaults: [vault] })
            isUntouched('Crons')
            unguardOutsideWrites()
            writeFileSync(join(vault, '.settings'), 'agents:\n  fullAuto: true\nfolderVisibility:\n  Private: hidden\n')
            linkAt(vault, '.daemon/crons', join(vault, 'Private'))
            isUntouched('Private')
            linkAt(vault, '.daemon/crons', join(vault, 'Crons'))
            linkAt(vault, '.daemon/processes', join(vault, 'Crons'))
            isUntouched('Crons')
        } finally {
            unguardOutsideWrites()
            setFullAuto(vault, false)
        }
    })
})
