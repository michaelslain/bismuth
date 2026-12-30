// A name that is no text in UTF-8 limits itself or the one folder it is in, and no session is refused for it
// unless what it hides is in a folder that cannot be closed.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, linkSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveConfinement } from '../src/agentBackends/confinement'
import { closeChat, openSession, type ChatFrame } from '../src/chat'
import { whichClaude } from '../src/claudeWhich'
import { buildDenyPaths, changedElsewhere, isDeniedPath, sandboxDenyRead, unnamedRefusal, type DenyEntry, type VisibilityChannel } from '../src/visibility'
import { makeVault, tempDir } from './helpers'
import { useTempHome } from './support/tempHome'

const HIDDEN = '---\nvisibility: hidden\n---\nx'
const CHAT_ONLY = '---\nvisibility: chat-only\n---\nx'
const onLinux = test.skipIf(process.platform !== 'linux')
const CHANNELS: VisibilityChannel[] = ['chat', 'daemon']

useTempHome()
let priorDaemon: string | undefined
beforeAll(() => {
    priorDaemon = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = tempDir('odd-daemon-')
})
afterAll(() => {
    if (priorDaemon === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = priorDaemon
})

const vaultWith = (files: Record<string, string> = {}) => realpathSync(makeVault({ '.settings': '', 'Open/o.md': 'x', ...files }))
const away = () => realpathSync(tempDir('away-'))
/** The path `name` in `folder`, with a byte after it that is no text in UTF-8, and `rest` below it. */
const odd = (folder: string, name = 'caf', ...rest: string[]) => Buffer.concat([Buffer.from(`${folder}/${name}`), Buffer.from([0xe9]), Buffer.from(rest.map(r => `/${r}`).join(''))])
const register = (...vaults: string[]) => writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify(vaults))

/** Which of `paths` the list closes. */
const closed = (list: DenyEntry[], paths: string[]) => paths.filter(p => isDeniedPath(list, p))
const folders = (list: DenyEntry[]) => list.filter(e => e.kind === 'folder').map(e => e.rel)

describe('an ordinary thing with a name that is no text', () => {
    onLinux('closes nothing more, on either channel', async () => {
        const vault = vaultWith({ 'Private/s.md': HIDDEN, 'Sub/a.md': 'x' })
        register(vault)
        writeFileSync(odd(vault), 'x')
        writeFileSync(odd(join(vault, 'Sub')), 'x')
        mkdirSync(odd(vault, 'deep', 'er'), { recursive: true })
        writeFileSync(odd(vault, 'deep', 'er/n.md'), '---\nvisibility: all\n---\nx')
        for (const channel of CHANNELS) {
            const list = await buildDenyPaths(vault, channel)
            expect(list.filter(e => e.kind !== 'runs').map(e => e.rel)).toEqual(['Private/s.md'])
            expect(unnamedRefusal(list, channel)).toBeNull()
        }
    })

    onLinux('counts for the channel it is hidden from alone', async () => {
        const vault = vaultWith({ 'Sub/a.md': 'x' })
        register(vault)
        writeFileSync(odd(join(vault, 'Sub')), CHAT_ONLY)
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
        expect(closed(await buildDenyPaths(vault, 'daemon'), ['Sub/a.md', 'Open/o.md'])).toEqual(['Sub/a.md'])
    })
})

describe('a hidden thing with a name that is no text', () => {
    onLinux('closes the folder it is in, and no other', async () => {
        const vault = vaultWith({ 'Sub/a.md': 'x', 'Other/b.md': 'x' })
        register(vault)
        writeFileSync(odd(join(vault, 'Sub')), HIDDEN)
        for (const channel of CHANNELS) {
            const list = await buildDenyPaths(vault, channel)
            expect(folders(list)).toEqual(['Sub'])
            expect(closed(list, ['Sub/a.md', 'Other/b.md', 'Open/o.md'])).toEqual(['Sub/a.md'])
            expect(sandboxDenyRead(list, vault)).toContain(join(vault, 'Sub'))
            expect(unnamedRefusal(list, channel)).toBeNull()
        }
    })

    onLinux('closes the named folder above a folder with such a name', async () => {
        const vault = vaultWith({ 'Sub/a.md': 'x' })
        register(vault)
        mkdirSync(odd(join(vault, 'Sub'), 'deep', 'er'), { recursive: true })
        writeFileSync(odd(join(vault, 'Sub'), 'deep', 'er/n.md'), HIDDEN)
        const list = await buildDenyPaths(vault, 'chat')
        expect(folders(list)).toEqual(['Sub'])
        expect(closed(list, ['Sub/a.md', 'Open/o.md'])).toEqual(['Sub/a.md'])
    })

    onLinux('closes the folder for a second name of a hidden note, and hides the second name of one with such a name', async () => {
        const vault = vaultWith({ 'Private/s.md': 'x', 'Sub/a.md': 'x' })
        register(vault)
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        linkSync(join(vault, 'Private/s.md'), odd(join(vault, 'Sub')))
        expect(closed(await buildDenyPaths(vault, 'chat'), ['Sub/a.md', 'Open/o.md'])).toEqual(['Sub/a.md'])
        writeFileSync(odd(join(vault, 'Private')), 'x')
        linkSync(odd(join(vault, 'Private')), join(vault, 'Open/second.md'))
        expect(closed(await buildDenyPaths(vault, 'chat'), ['Open/second.md', 'Open/o.md'])).toEqual(['Open/second.md'])
    })

    onLinux('closes the folder for a picture with the name of a hidden note', async () => {
        const vault = vaultWith({ 'Sub/x.md': HIDDEN })
        register(vault)
        writeFileSync(Buffer.concat([Buffer.from(join(vault, 'Sub/x.')), Buffer.from([0xe9])]), 'x')
        expect(folders(await buildDenyPaths(vault, 'chat'))).toEqual(['Sub'])
    })

    // root reads every file
    test.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)('closes the folder when it cannot be read', async () => {
        const vault = vaultWith({ 'Sub/a.md': 'x' })
        register(vault)
        writeFileSync(odd(join(vault, 'Sub')), 'x')
        chmodSync(odd(join(vault, 'Sub')), 0)
        expect(folders(await buildDenyPaths(vault, 'chat'))).toEqual(['Sub'])
    })

    onLinux('thrown away closes the trash alone', async () => {
        const vault = vaultWith({ '.trash/1700000000000-t.md': 'x' })
        register(vault)
        writeFileSync(odd(join(vault, '.trash')), HIDDEN)
        const list = await buildDenyPaths(vault, 'chat')
        expect(folders(list)).toEqual(['.trash'])
        expect(closed(list, ['Open/o.md'])).toEqual([])
    })
})

describe('a link with a name that is no text', () => {
    const setUp = () => {
        const vault = vaultWith({ 'Private/s.md': HIDDEN, 'Sub/a.md': 'x' })
        register(vault)
        return vault
    }

    onLinux('to a note that is shown, to a hidden one or to nothing closes nothing more', async () => {
        const vault = setUp()
        symlinkSync(join(vault, 'Open/o.md'), odd(join(vault, 'Sub'), 'shown'))
        symlinkSync('../Private/s.md', odd(join(vault, 'Sub'), 'hidden'))
        symlinkSync(join(vault, 'Private'), odd(join(vault, 'Sub'), 'folder'))
        symlinkSync('nowhere', odd(join(vault, 'Sub'), 'none'))
        mkdirSync(odd(vault, 'deep'))
        symlinkSync('../Private/s.md', odd(vault, 'deep', 'l.md'))
        for (const channel of CHANNELS) {
            const list = await buildDenyPaths(vault, channel)
            expect(list.filter(e => e.kind !== 'runs').map(e => e.rel)).toEqual(['Private/s.md'])
            expect(unnamedRefusal(list, channel)).toBeNull()
        }
    })

    onLinux('to a hidden note outside closes that note', async () => {
        const vault = setUp()
        const out = away()
        writeFileSync(join(out, 'h.md'), HIDDEN)
        writeFileSync(join(out, 'o.md'), 'x')
        symlinkSync(join(out, 'h.md'), odd(vault, 'a'))
        symlinkSync(out, odd(vault, 'b'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(closed(list, [join(out, 'h.md'), join(out, 'o.md'), 'Sub/a.md'])).toEqual([join(out, 'h.md')])
        expect(unnamedRefusal(list)).toBeNull()
    })
})

describe('a link to a path that is no text', () => {
    const setUp = () => {
        const vault = vaultWith({ 'Sub/a.md': 'x', 'Other/b.md': 'x' })
        register(vault)
        return vault
    }

    onLinux('in the vault is as hidden as what it leads to', async () => {
        const vault = setUp()
        mkdirSync(odd(join(vault, 'Sub'), 'dir'))
        writeFileSync(odd(join(vault, 'Sub'), 'dir', 'n.md'), HIDDEN)
        writeFileSync(odd(join(vault, 'Sub')), HIDDEN)
        symlinkSync(odd('../Sub'), join(vault, 'Open/l.md'))
        symlinkSync(odd('../Sub', 'dir'), join(vault, 'Open/d'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(closed(list, ['Open/l.md', 'Open/d/n.md', 'Sub/a.md', 'Open/o.md', 'Other/b.md'])).toEqual(['Open/l.md', 'Open/d/n.md', 'Sub/a.md'])
        expect(unnamedRefusal(list)).toBeNull()
    })

    onLinux('to a folder of the vault, in a hidden folder, closes the folder around its end too', async () => {
        const vault = setUp()
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Other: hidden\n')
        mkdirSync(odd(join(vault, 'Sub'), 'dir'))
        writeFileSync(odd(join(vault, 'Sub'), 'dir', 'n.md'), 'x')
        symlinkSync(odd('../Sub', 'dir'), join(vault, 'Other/d'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(closed(list, ['Other/d/n.md', 'Sub/a.md', 'Open/o.md'])).toEqual(['Other/d/n.md', 'Sub/a.md'])
        expect(unnamedRefusal(list)).toBeNull()
    })

    onLinux('in the vault that is shown closes nothing', async () => {
        const vault = setUp()
        writeFileSync(odd(join(vault, 'Sub')), 'x')
        symlinkSync(odd('../Sub'), join(vault, 'Open/l.md'))
        expect(await buildDenyPaths(vault, 'chat')).toEqual([])
    })

    onLinux('outside closes the folder around the end, when the end is hidden', async () => {
        for (const byOddName of [false, true]) {
            const vault = setUp()
            const out = away()
            mkdirSync(join(out, 'in'))
            writeFileSync(join(out, 'in/o.md'), 'x')
            writeFileSync(join(out, 'o.md'), 'x')
            writeFileSync(odd(join(out, 'in')), 'x')
            symlinkSync(odd(join(out, 'in')), byOddName ? odd(vault, 'l') : join(vault, 'l.md'))
            expect(await buildDenyPaths(vault, 'chat')).toEqual([])
            writeFileSync(odd(join(out, 'in')), HIDDEN)
            const list = await buildDenyPaths(vault, 'chat')
            expect(closed(list, [join(out, 'in/o.md'), join(out, 'o.md'), 'Open/o.md'])).toEqual([join(out, 'in/o.md')])
            expect(unnamedRefusal(list)).toBeNull()
        }
    })

    onLinux('outside closes it for a folder that holds a hidden note, and for a note beside one that hides itself', async () => {
        for (const files of [{ 'n.md': HIDDEN }, { 'n.md': 'x', 'n.txt': 'x' }]) {
            const vault = setUp()
            const out = away()
            mkdirSync(odd(out, 'dir'))
            for (const [name, text] of Object.entries(files)) writeFileSync(odd(out, 'dir', name), text)
            symlinkSync(odd(out, 'dir'), join(vault, 'N'))
            const hides = Object.values(files).includes(HIDDEN)
            expect(closed(await buildDenyPaths(vault, 'chat'), ['N/n.md', join(out, 'other')])).toEqual(hides ? ['N/n.md', join(out, 'other')] : [])
        }
        const vault = setUp()
        const out = away()
        writeFileSync(odd(out, 'n'), 'x')
        writeFileSync(join(out, 'caf\uFFFD.md'), 'x')
        writeFileSync(Buffer.concat([odd(out, 'n'), Buffer.from('.md')]), HIDDEN)
        symlinkSync(odd(out, 'n'), join(vault, 'l'))
        expect(closed(await buildDenyPaths(vault, 'chat'), ['l', join(out, 'x')])).toEqual(['l', join(out, 'x')])
    })

    onLinux('is looked at again when what it leads to hides itself', async () => {
        const vault = setUp()
        const out = away()
        writeFileSync(odd(out), 'x')
        symlinkSync(odd(out), odd(vault, 'l'))
        await Bun.sleep(30)
        const list = await buildDenyPaths(vault, 'chat')
        expect(await changedElsewhere(list)).toBe(false)
        writeFileSync(odd(out), HIDDEN)
        expect(await changedElsewhere(list)).toBe(true)
    })
})

describe('a link with a name that is no text, into a folder of another user', () => {
    // root opens every folder, so there is none it is kept out of
    test.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)('closes no more than the link to it', async () => {
        const vault = vaultWith()
        register(vault)
        symlinkSync('/root/nothing', odd(vault))
        symlinkSync(odd(vault), join(vault, 'l.md'))
        const list = await buildDenyPaths(vault, 'chat')
        expect(closed(list, ['l.md', 'Open/o.md'])).toEqual(['l.md'])
        expect(unnamedRefusal(list)).toBeNull()
    })
})

describe('a hidden thing that no folder can be closed for', () => {
    const setUp = () => {
        const vault = vaultWith({ 'Sub/a.md': 'x' })
        register(vault)
        return vault
    }

    onLinux('at the top of the vault closes nothing else, and is told to the person by name', async () => {
        const vault = setUp()
        writeFileSync(odd(vault), HIDDEN)
        for (const channel of CHANNELS) {
            const list = await buildDenyPaths(vault, channel)
            expect(closed(list, ['Sub/a.md', 'Open/o.md'])).toEqual([])
            expect(unnamedRefusal(list, channel)).toContain(vault)
            expect(unnamedRefusal(list, channel)).toContain('Rename')
        }
        expect(unnamedRefusal(await buildDenyPaths(vault, 'chat'), 'chat')).toContain('caf\uFFFD')
        // what the daemon is told is kept where its runs read
        expect(unnamedRefusal(await buildDenyPaths(vault, 'daemon'), 'daemon')).not.toContain('caf')
    })

    onLinux('also as a second name of a hidden note, or a folder with a hidden note', async () => {
        for (const make of [
            (vault: string) => linkSync(join(vault, 'Private/s.md'), odd(vault)),
            (vault: string) => {
                mkdirSync(odd(vault))
                writeFileSync(odd(vault, 'caf', 'n.md'), HIDDEN)
            },
        ]) {
            const vault = vaultWith({ 'Private/s.md': HIDDEN })
            register(vault)
            make(vault)
            expect(unnamedRefusal(await buildDenyPaths(vault, 'chat'))).toContain('caf\uFFFD')
        }
    })

    onLinux('outside in the temp folder itself', async () => {
        const vault = setUp()
        const temp = away()
        const prior = process.env.TMPDIR
        writeFileSync(odd(temp), HIDDEN)
        symlinkSync(odd(temp), join(vault, 'l.md'))
        process.env.TMPDIR = temp
        try {
            const list = await buildDenyPaths(vault, 'chat')
            expect(closed(list, ['l.md', join(temp, 'x')])).toEqual(['l.md'])
            expect(unnamedRefusal(list)).toContain(temp)
        } finally {
            if (prior === undefined) delete process.env.TMPDIR
            else process.env.TMPDIR = prior
        }
    })

    test.skipIf(process.platform !== 'linux' || !whichClaude())('refuses a chat before claude starts', async () => {
        const vault = setUp()
        writeFileSync(odd(vault), HIDDEN)
        const frames: ChatFrame[] = []
        await openSession('odd-name-chat', vault, f => frames.push(f))
        closeChat('odd-name-chat')
        expect(frames).toContainEqual({ type: 'error', code: 'visibility-refused', binary: 'claude', message: unnamedRefusal(await buildDenyPaths(vault, 'chat'))! })
    })

    onLinux('refuses codex, on both channels, and not the list of the vault', async () => {
        const vault = setUp()
        writeFileSync(odd(vault), HIDDEN)
        for (const channel of CHANNELS) {
            const c = await resolveConfinement('codex', vault, '/nonexistent/codex', { HOME: process.env.HOME }, channel)
            expect(c.kind === 'refused' && c.message).toBe(unnamedRefusal(await buildDenyPaths(vault, channel), channel)!)
        }
        renameSync(odd(vault), join(vault, 'Sub/named.md'))
        expect(unnamedRefusal(await buildDenyPaths(vault, 'chat'))).toBeNull()
    })
})

describe('a name that is no text in a folder another vault hides', () => {
    const setUp = () => {
        const other = vaultWith({ 'Private/s.md': 'x' })
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        const vault = vaultWith({ 'Sub/a.md': 'x' })
        register(vault, other)
        return { vault, other }
    }

    onLinux('closes the folder a link of this vault reaches it by', async () => {
        const { vault, other } = setUp()
        writeFileSync(odd(join(other, 'Private')), 'x')
        symlinkSync(join(other, 'Private'), join(vault, 'P'))
        for (const channel of CHANNELS) {
            const list = await buildDenyPaths(vault, channel)
            expect(closed(list, ['P/s.md', join(other, 'Private/any'), 'Sub/a.md'])).toEqual(['P/s.md', join(other, 'Private/any')])
            expect(unnamedRefusal(list, channel)).toBeNull()
        }
    })

    onLinux('beside the vault has the shell refused, and nothing for an empty folder', async () => {
        const top = realpathSync(tempDir('around-'))
        const vault = join(top, 'in/vault')
        mkdirSync(vault, { recursive: true })
        writeFileSync(join(vault, 'a.md'), 'x')
        writeFileSync(join(top, '.settings'), 'folderVisibility:\n  in: hidden\n')
        mkdirSync(join(vault, '.git'))
        symlinkSync(top, join(vault, '.git/x'))
        register(vault, top)
        mkdirSync(odd(join(top, 'in'), 'empty'))
        expect(unnamedRefusal(await buildDenyPaths(vault, 'chat'))).toBeNull()
        writeFileSync(odd(join(top, 'in')), 'x')
        const list = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(list, 'a.md')).toBe(false)
        expect(unnamedRefusal(list)).toContain('caf\uFFFD')
    })
})
