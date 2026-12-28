import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pressButton } from '../src/buttons/buttonState'
import { createDaemonPage, listDaemonPages, PAGE_STATE, readPageFile, readPageState, resolvePage, unjudgedPages, writePageState } from '../src/daemonPages'
import { isKeptUnknown, makeKeptFolder, writeKept } from '../src/keptFolder'
import { moveEntry } from '../src/files'
import { guardOutsideWrites, unguardOutsideWrites } from '../src/outsideWrite'
import { isStrayLink } from '../src/strayLink'
import { buildDenyPaths, isDeniedPath } from '../src/visibility'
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
