import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { existsSync, linkSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ownPlace } from '../src/ownName'
import { hiddenNameCheck } from '../src/strayLink'
import { createDenyEntries } from '../src/server/denyMemo'
import { buildDenyPaths, changedElsewhere, isDeniedPath, leadsTo } from '../src/visibility'
import { makeVault, tempDir } from './helpers'

const HIDDEN = '---\nvisibility: hidden\n---\nx'
const SHOWN = '---\nvisibility: all\n---\nx'
const priorDaemon = process.env.BISMUTH_DAEMON_DIR
const spies: { mockRestore: () => void }[] = []
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('later-daemon-')
})
afterEach(() => {
    for (const s of spies.splice(0)) s.mockRestore()
    if (priorDaemon === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = priorDaemon
})
const register = (...vaults: string[]) => writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify(vaults))
const vaultWith = (files: Record<string, string> = {}) => realpathSync(makeVault({ '.settings': '', 'Open/o.md': 'x', ...files }))
const away = () => realpathSync(tempDir('away-'))
const put = (at: string, text: string) => {
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, text)
}
const link = (to: string | Buffer, at: string | Buffer) => {
    if (typeof at === 'string') mkdirSync(dirname(at), { recursive: true })
    symlinkSync(to, at)
}
const rules = (vault: string, ...folders: string[]) => writeFileSync(join(vault, '.settings'), `folderVisibility:\n${folders.map(f => `  ${f}: hidden\n`).join('')}`)
/** A path of `folder` with a name that is no text in UTF-8. */
const odd = (folder: string, ...rest: string[]) => Buffer.concat([Buffer.from(`${folder}/caf`), Buffer.from([0xe9]), Buffer.from(rest.map(r => `/${r}`).join(''))])
/** Longer than the steps in which a system counts the time of a change. */
const settle = () => Bun.sleep(25)

const onLinux = test.skipIf(process.platform !== 'linux')

/** A vault beside another one that hides a folder. */
const two = (files: Record<string, string> = {}) => {
    const other = vaultWith({ 'Private/s.md': 'x', 'Private/deep/d.md': 'x' })
    rules(other, 'Private')
    const vault = vaultWith(files)
    register(vault, other)
    return { other, vault }
}

describe('a remembered list and the folders of the vault that start with a dot', () => {
    const asker = (vault: string) => {
        const { denyEntriesForRequest } = createDenyEntries({ vault, requestChannel: () => 'chat', version: () => 1, forget() {} })
        return () => denyEntriesForRequest(new Request('http://localhost/'))
    }
    const files = { '.git/HEAD': 'x', '.git/objects/ab/1': 'x', '.obs/plugins/p.md': 'x', '.trash/t.md': 'x' }
    const cases: Record<string, { then: (vault: string, other: string) => void; note: string }> = {
        'a link in such a folder': { then: (v, o) => link(join(o, 'Private'), join(v, '.obs/l')), note: '.obs/l/s.md' },
        'a link to one note deep in it': { then: (v, o) => link(join(o, 'Private/s.md'), join(v, '.obs/plugins/l.md')), note: '.obs/plugins/l.md' },
        'a link in a new folder there': { then: (v, o) => link(join(o, 'Private'), join(v, '.obs/new/er/l')), note: '.obs/new/er/l/s.md' },
        'a link in the folder of git': { then: (v, o) => link(join(o, 'Private'), join(v, '.git/x')), note: '.git/x/s.md' },
        'a link in a new folder of git': { then: (v, o) => link(join(o, 'Private'), join(v, '.git/objects/cd/x')), note: '.git/objects/cd/x/s.md' },
        'a link at the top with such a name': { then: (v, o) => link(join(o, 'Private/s.md'), join(v, '.l.md')), note: '.l.md' },
        'a link with such a name in an ordinary folder': { then: (v, o) => link(join(o, 'Private/s.md'), join(v, 'Open/.l.md')), note: 'Open/.l.md' },
        'a new folder with such a name': { then: (v, o) => link(join(o, 'Private'), join(v, '.new/l')), note: '.new/l/s.md' },
        'a note there that hides itself': { then: v => put(join(v, '.obs/h.md'), HIDDEN), note: '.obs/h.md' },
        'a second name there of a hidden note': { then: (v, o) => linkSync(join(o, 'Private/s.md'), join(v, '.obs/h.md')), note: '.obs/h.md' },
        'an edit there that hides a note': { then: v => writeFileSync(join(v, '.obs/plugins/p.md'), HIDDEN), note: '.obs/plugins/p.md' },
    }
    for (const [what, { then, note }] of Object.entries(cases))
        test(`is made again for ${what}`, async () => {
            const { vault, other } = two(files)
            await settle()
            const ask = asker(vault)
            const before = await ask()
            expect(isDeniedPath(before, note)).toBe(false)
            expect(await ask()).toBe(before)
            then(vault, other)
            const after = await ask()
            expect(isDeniedPath(after, note)).toBe(true)
        })

    test('stays as it is while git, the trash and the app itself write there', async () => {
        const { vault } = two({ ...files, '.daemon/memory/m.md': 'x' })
        await settle()
        const list = await buildDenyPaths(vault, 'chat')
        put(join(vault, '.git/objects/ef/2'), 'x')
        writeFileSync(join(vault, '.git/HEAD'), 'y')
        put(join(vault, '.git/index.lock'), 'x')
        rmSync(join(vault, '.git/objects/ab'), { recursive: true })
        put(join(vault, '.trash/u.md'), 'x')
        put(join(vault, '.daemon/pages/p.md'), 'x')
        put(join(vault, '.daemon/memory/n.md'), 'x')
        writeFileSync(join(vault, '.obs/plugins/p.md'), 'more')
        put(join(vault, '.obs/q.md'), 'x')
        put(join(vault, 'Open/new.md'), HIDDEN) // the watcher tells of that one
        expect(await changedElsewhere(list)).toBe(false)
    })
})

describe('a remembered list and new files that hide nothing by themselves', () => {
    const TMP = '.0123456789abcdef.12.345.tmp'
    const setUp = async () => {
        const { vault, other } = two({ 'Mine/a.md': 'x', '.obs/p.md': 'x' })
        rules(vault, 'Mine')
        await settle()
        return { vault, other, list: await buildDenyPaths(vault, 'chat') }
    }
    test('stays as it is while the app saves a hidden note, for the file of the Finder and for the lock of an editor', async () => {
        const { vault, list } = await setUp()
        writeFileSync(join(vault, 'Mine', TMP), 'x')
        writeFileSync(join(vault, 'Open', TMP), HIDDEN)
        for (const at of ['Mine', '.obs', '']) writeFileSync(join(vault, at, '.DS_Store'), 'x')
        link('user@host.1:2', join(vault, 'Open/.#o.md'))
        link('user@host.1:2', join(vault, '.obs/.#p.md'))
        expect(await changedElsewhere(list)).toBe(false)
        for (const at of ['Mine', 'Open']) rmSync(join(vault, at, TMP))
        rmSync(join(vault, 'Open/.#o.md'))
        expect(await changedElsewhere(list)).toBe(false)
        // something is at the end of the other one now
        put(join(vault, '.obs/user@host.1:2'), 'x')
        expect(await changedElsewhere(list)).toBe(true)
    })

    test('but not for a second name of a hidden note that is called so', async () => {
        for (const name of [TMP, '.DS_Store']) {
            const { vault, other, list } = await setUp()
            linkSync(join(other, 'Private/s.md'), join(vault, 'Open', name))
            expect(await changedElsewhere(list)).toBe(true)
        }
    })

    test('and is made again for one that an edit hides later', async () => {
        const { vault, other } = await setUp()
        const out = away()
        mkdirSync(join(out, 'in'))
        link(out, join(vault, 'N'))
        await settle()
        for (const at of [join(vault, '.obs/new.md'), join(out, 'in/new.md')]) {
            const list = await buildDenyPaths(vault, 'chat')
            writeFileSync(at, 'x')
            for (let i = 0; i < 2; i++) expect(await changedElsewhere(list)).toBe(false)
            await settle()
            expect(await changedElsewhere(list)).toBe(false)
            writeFileSync(at, HIDDEN)
            expect(await changedElsewhere(list)).toBe(true)
        }
        // or takes its place
        const list = await buildDenyPaths(vault, 'chat')
        const at = join(vault, '.obs/other.md')
        writeFileSync(at, 'x')
        expect(await changedElsewhere(list)).toBe(false)
        rmSync(at)
        linkSync(join(other, 'Private/s.md'), at)
        expect(await changedElsewhere(list)).toBe(true)
    })
})

describe('a remembered list and files it knows already', () => {
    const setUp = async (make: (vault: string) => void) => {
        const { vault, other } = two({ '.obs/p.md': 'x' })
        make(vault)
        await settle()
        return { vault, other, list: await buildDenyPaths(vault, 'chat') }
    }
    test('is made again for a second name of a hidden note in place of the file of the Finder', async () => {
        const { vault, other, list } = await setUp(() => {})
        const at = join(vault, '.obs/.DS_Store')
        writeFileSync(at, 'x')
        expect(await changedElsewhere(list)).toBe(false)
        rmSync(at)
        linkSync(join(other, 'Private/s.md'), at)
        expect(await changedElsewhere(list)).toBe(true)
    })

    onLinux('is made again for a second name that is no text, and for a link in place of the first', async () => {
        for (const make of [
            (vault: string, other: string) => linkSync(join(other, 'Private/s.md'), Buffer.concat([Buffer.from(join(vault, '.obs/caf')), Buffer.from([0xe8])])),
            (vault: string, other: string) => {
                rmSync(odd(join(vault, '.obs')))
                link(join(other, 'Private'), odd(join(vault, '.obs')))
            },
        ]) {
            const { vault, other, list } = await setUp(v => writeFileSync(odd(join(v, '.obs')), 'x'))
            make(vault, other)
            expect(await changedElsewhere(list)).toBe(true)
        }
    })

    test('is made again for a note that is shown again while a file of the same name comes', async () => {
        const { vault, list } = await setUp(v => writeFileSync(join(v, '.obs/a.md'), HIDDEN))
        writeFileSync(join(vault, '.obs/a.md'), 'x')
        writeFileSync(join(vault, '.obs/a.png'), 'x')
        expect(await changedElsewhere(list)).toBe(true)
    })

    test('stays as it is when the lock of an editor goes, or another one takes its place', async () => {
        const { vault, list } = await setUp(v => link('user@host.1:2', join(v, 'Open/.#o.md')))
        rmSync(join(vault, 'Open/.#o.md'))
        expect(await changedElsewhere(list)).toBe(false)
        link('user@host.3:4', join(vault, 'Open/.#o.md'))
        expect(await changedElsewhere(list)).toBe(false)
        writeFileSync(join(vault, 'Open/user@host.3:4'), 'x')
        expect(await changedElsewhere(list)).toBe(true)
    })

    test('is made again for a note thrown away into a trash kept outside, which may come from a hidden folder', async () => {
        const out = away()
        const { vault, list } = await setUp(v => {
            put(join(v, 'Mine/s.md'), 'x')
            rules(v, 'Mine')
            link(out, join(v, '.trash'))
        })
        renameSync(join(vault, 'Mine/s.md'), join(out, '1-s.md'))
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), '.trash/1-s.md')).toBe(true)
    })
})

test('a remembered list goes by the name of the link that a base outside is reached by', async () => {
    const { vault } = two()
    const at = join(away(), 'b.txt')
    writeFileSync(at, '{"view":"table"}\n')
    link(at, join(vault, 'b.base.jsonl'))
    await settle()
    const list = await buildDenyPaths(vault, 'chat')
    writeFileSync(at, '{"view":"table","visibility":"hidden"}\n')
    expect(await changedElsewhere(list)).toBe(true)
    expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'b.base.jsonl')).toBe(true)
})

describe('a remembered list and a `.daemon` or trash kept outside the vault', () => {
    const cases: Record<string, (vault: string, other: string, out: string) => { made: string; note: string }> = {
        'memory in a folder that another vault hides': (vault, other) => {
            link(join(other, 'Private'), join(vault, '.daemon/memory'))
            return { made: join(other, 'Private/n.md'), note: '.daemon/memory/n.md' }
        },
        'a hidden folder in a `.daemon` outside': (vault, _, out) => {
            rules(vault, '.daemon/old')
            put(join(out, 'old/a.md'), 'x')
            link(out, join(vault, '.daemon'))
            return { made: join(out, 'old/n.md'), note: '.daemon/old/n.md' }
        },
        'a link in the trash to a folder that an open one leads to': (vault, _, out) => {
            rules(vault, 'Mine')
            writeFileSync(join(out, 'a.md'), 'x')
            link(out, join(vault, 'Open/l'))
            link(out, join(vault, '.trash/1-l'))
            return { made: join(out, 'n.md'), note: 'Open/l/n.md' }
        },
    }
    for (const [what, make] of Object.entries(cases))
        test(`is made again for a new note there: ${what}`, async () => {
            const { vault, other } = two({ 'Mine/m.md': 'x' })
            const { made, note } = make(vault, other, away())
            await settle()
            const list = await buildDenyPaths(vault, 'chat')
            writeFileSync(made, 'x')
            expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), note)).toBe(true)
            expect(await changedElsewhere(list)).toBe(true)
        })
})

describe('names that are no text, in a folder another vault hides', () => {
    const setUp = (make: (hidden: string, out: string) => void) => {
        const { vault, other } = two()
        const out = away()
        writeFileSync(join(out, 'n.md'), 'x')
        make(join(other, 'Private'), out)
        link(join(out, 'n.md'), join(vault, 'n.md'))
        return vault
    }
    const cases: Record<string, (hidden: string, out: string) => void> = {
        'a link to the note': (hidden, out) => link(join(out, 'n.md'), odd(hidden)),
        'a link to its folder': (hidden, out) => link(out, odd(join(hidden, 'deep'))),
        'a link in a folder with such a name': (hidden, out) => {
            mkdirSync(odd(hidden))
            link(out, odd(hidden, 'l'))
        },
        'a second name of the note': (hidden, out) => linkSync(join(out, 'n.md'), odd(hidden)),
    }
    for (const [what, make] of Object.entries(cases))
        onLinux(`hide what they lead to: ${what}`, async () => {
            expect(isDeniedPath(await buildDenyPaths(setUp(make), 'chat'), 'n.md')).toBe(true)
        })

    onLinux('and an ordinary file, or a link to nothing, hides no other', async () => {
        const vault = setUp((hidden, out) => {
            writeFileSync(odd(hidden), 'x')
            link(join(out, 'none'), odd(join(hidden, 'deep')))
        })
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'n.md')).toBe(false)
    })
})

describe('a link to a place whose path is longer than the system takes', () => {
    /** Makes a folder at a path of about 4,800 characters in `top`, with a note, and a short way in: a link halfway. */
    const longIn = (top: string): string => {
        const name = 'd'.repeat(200)
        const half = Array<string>(12).fill(name).join('/')
        mkdirSync(join(top, half), { recursive: true })
        link(join(top, half), join(top, 'half'))
        mkdirSync(join(top, 'half', half), { recursive: true })
        link(`half/${half}`, join(top, 'way'))
        writeFileSync(join(top, 'way/n.md'), 'x')
        return join(top, 'way')
    }
    onLinux('is closed, and the rest of the vault stays open', async () => {
        const { vault, other } = two({ '.git/HEAD': 'x' })
        const way = longIn(away())
        link(way, join(vault, 'F'))
        link(join(way, 'n.md'), join(vault, 'f.md'))
        link(way, join(vault, '.git/x'))
        link(join(way, 'none.md'), join(vault, 'none.md'))
        link(join(other, 'Private'), join(vault, 'P'))
        const list = await buildDenyPaths(vault, 'chat')
        for (const at of ['F/n.md', 'f.md', '.git/x/n.md', 'P/s.md']) expect([at, isDeniedPath(list, at)]).toEqual([at, true])
        expect(isDeniedPath(list, 'Open/o.md')).toBe(false)
        await settle()
        expect(await changedElsewhere(list)).toBe(false)
    })

    onLinux('in a folder that another vault hides leaves the list as it is', async () => {
        const { vault, other } = two()
        link(join(other, 'Private'), join(vault, 'P'))
        link(longIn(away()), join(other, 'Private/F'))
        const list = await buildDenyPaths(vault, 'chat')
        expect([isDeniedPath(list, 'P/s.md'), isDeniedPath(list, 'Open/o.md')]).toEqual([true, false])
    })
})

describe('a note with a name that is no text, in a folder that a rule hides', () => {
    const setUp = (files: Record<string, string>) => {
        const vault = vaultWith({ 'Private/a.md': 'x', ...files })
        register(vault)
        rules(vault, 'Private')
        writeFileSync(odd(join(vault, 'Private')), 'x')
        return vault
    }
    onLinux('has it close the folder whole, also with a note in it that is shown', async () => {
        const list = await buildDenyPaths(setUp({ 'Private/b.md': SHOWN }), 'chat')
        expect(['Private/a.md', 'Private/b.md', 'Open/o.md'].map(p => isDeniedPath(list, p))).toEqual([true, true, false])
    })

    onLinux('has it close the folder whole where nothing is shown', async () => {
        const list = await buildDenyPaths(setUp({}), 'chat')
        expect(list.some(e => e.kind === 'folder' && e.rel === 'Private')).toBe(true)
        expect([isDeniedPath(list, 'Private/any'), isDeniedPath(list, 'Open/o.md')]).toEqual([true, false])
    })

    onLinux('and has it close a hidden folder in the `.daemon` too', async () => {
        const vault = vaultWith({ '.daemon/old/a.md': 'x', '.daemon/pages/p.md': 'x' })
        register(vault)
        rules(vault, '.daemon/old')
        writeFileSync(odd(join(vault, '.daemon/old')), 'x')
        const list = await buildDenyPaths(vault, 'chat')
        expect(['.daemon/old/any', '.daemon/pages/p.md'].map(p => isDeniedPath(list, p))).toEqual([true, false])
        const out = away()
        renameSync(join(vault, '.daemon'), join(out, 'daemon'))
        link(join(out, 'daemon'), join(vault, '.daemon'))
        const outside = await buildDenyPaths(vault, 'chat')
        expect(['.daemon/old/any', join(out, 'daemon/old/any'), '.daemon/pages/p.md'].map(p => isDeniedPath(outside, p))).toEqual([true, true, false])
    })

    onLinux('and counts for nothing when it shows itself, while one thrown away closes the trash alone', async () => {
        const vault = setUp({ 'Private/b.md': SHOWN, '.trash/t.md': 'x' })
        writeFileSync(odd(join(vault, 'Private')), SHOWN)
        writeFileSync(odd(join(vault, '.trash')), 'x')
        const list = await buildDenyPaths(vault, 'chat')
        expect(['Private/b.md', '.trash/any', 'Open/o.md'].map(p => isDeniedPath(list, p))).toEqual([false, true, false])
    })
})

describe('a note outside the vault that a link leads to', () => {
    const setUp = async () => {
        const { vault } = two()
        const out = away()
        writeFileSync(join(out, 'n.md'), 'x')
        writeFileSync(join(out, 'pic.md'), 'x')
        writeFileSync(join(out, 'pic.png'), 'x')
        link(join(out, 'n.md'), join(vault, 'n.md'))
        link(join(out, 'pic.png'), join(vault, 'pic.png'))
        await settle()
        return { vault, out, list: await buildDenyPaths(vault, 'chat') }
    }
    test('has the list made again for an edit that hides it, and for one that shows it', async () => {
        const { vault, out, list } = await setUp()
        writeFileSync(join(out, 'n.md'), HIDDEN)
        expect(await changedElsewhere(list)).toBe(true)
        const hidden = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(hidden, 'n.md')).toBe(true)
        writeFileSync(join(out, 'n.md'), 'x')
        expect(await changedElsewhere(hidden)).toBe(true)
    })

    test('and for an edit that hides the note beside a linked picture', async () => {
        const { vault, out, list } = await setUp()
        writeFileSync(join(out, 'pic.md'), HIDDEN)
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'pic.png')).toBe(true)
    })

    test('but not for an ordinary edit, which would start an open chat again', async () => {
        const { out, list } = await setUp()
        for (const text of ['more', '---\ntitle: a\n---\nx', '']) {
            writeFileSync(join(out, 'n.md'), text)
            expect(await changedElsewhere(list)).toBe(false)
        }
        writeFileSync(join(out, 'new'), 'more')
        renameSync(join(out, 'new'), join(out, 'n.md'))
        expect(await changedElsewhere(list)).toBe(false)
    })

    test('has it made again for a second name of a hidden note in its place', async () => {
        const { vault, other } = two()
        const out = away()
        writeFileSync(join(out, 'n.md'), SHOWN)
        link(join(out, 'n.md'), join(vault, 'n.md'))
        await settle()
        const list = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(list, 'n.md')).toBe(false)
        rmSync(join(out, 'n.md'))
        linkSync(join(other, 'Private/s.md'), join(out, 'n.md'))
        expect(await changedElsewhere(list)).toBe(true)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'n.md')).toBe(true)
    })
})

test('a new list has a second name of a file that was hidden in another vault a moment ago', async () => {
    const { vault, other } = two()
    const out = away()
    writeFileSync(join(out, 'pic.png'), 'x')
    linkSync(join(out, 'pic.png'), join(other, 'Open/pic.png'))
    link(join(out, 'pic.png'), join(vault, 'pic.png'))
    expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'pic.png')).toBe(false)
    // hides the picture beside it too
    writeFileSync(join(other, 'Open/pic.md'), HIDDEN)
    expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'pic.png')).toBe(true)
})

describe('a file with two names', () => {
    const setUp = () => {
        const vault = vaultWith({ 'Private/s.md': 'x' })
        linkSync(join(vault, 'Private/s.md'), join(vault, 'Open/second.md'))
        return { vault, asked: join(vault, 'Open/second.md'), told: join(vault, 'Private/s.md') }
    }
    test('is at the name it was asked by, whichever the system tells', () => {
        const { vault, asked, told } = setUp()
        expect(ownPlace(asked, told)).toBe(asked)
        expect(ownPlace(told, asked)).toBe(told)
        // the other name may be gone by then
        expect(ownPlace(asked, join(vault, 'gone.md'))).toBe(asked)
    })

    test('also by a link, or more than one', () => {
        const { vault, asked, told } = setUp()
        link('../Open/second.md', join(vault, 'L/one.md'))
        link(join(vault, 'L'), join(vault, 'M'))
        link('M/one.md', join(vault, 'two.md'))
        for (const at of ['L/one.md', 'M/one.md', 'two.md']) expect(ownPlace(join(vault, at), told)).toBe(asked)
    })

    test('by the folder above the place that a link leads to, for `..` after it', async () => {
        const { vault, told } = setUp()
        rules(vault, 'Private')
        register(vault)
        mkdirSync(join(vault, 'Private/sub'))
        link('../Private/sub', join(vault, 'Open/jump'))
        link('jump/../s.md', join(vault, 'Open/m.md'))
        // what the names alone lead to
        writeFileSync(join(vault, 'Open/s.md'), 'x')
        expect([ownPlace(join(vault, 'Open/m.md'), told), leadsTo(join(vault, 'Open/m.md'))]).toEqual([told, told])
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'Open/m.md')).toBe(true)
    })

    onLinux('and where the system tells for a way by a name that is no text', async () => {
        const { vault, told } = setUp()
        rules(vault, 'Private')
        register(vault)
        const out = away()
        link(join(vault, 'Private'), odd(out))
        link(odd(out, 's.md'), join(vault, 'Open/l.md'))
        // how the name reads as text
        put(join(out, 'caf\uFFFD/s.md'), 'x')
        expect(leadsTo(join(vault, 'Open/l.md'))).toBe(told)
        expect(isDeniedPath(await buildDenyPaths(vault, 'chat'), 'Open/l.md')).toBe(true)
    })

    test('and a file with one name, or a folder, is where the system tells', () => {
        const { vault } = setUp()
        const [note, folder] = [join(vault, 'Open/o.md'), join(vault, 'Open')]
        link(note, join(vault, 'l.md'))
        expect([ownPlace(join(vault, 'l.md'), note), ownPlace(join(vault, 'x'), folder)]).toEqual([note, folder])
    })

    test('stays hidden, or readable, while another process looks it up by the other name', async () => {
        const { vault, asked, told } = setUp()
        rules(vault, 'Private')
        writeFileSync(join(vault, 'Open/a.md'), 'x')
        linkSync(join(vault, 'Open/a.md'), join(vault, 'b.md'))
        register(vault)
        const script = `const { realpathSync, statSync } = require('node:fs'); process.stdin.on('data', () => process.exit(0)); const all = ${JSON.stringify([asked, told, join(vault, 'Open/a.md'), join(vault, 'b.md')])}; console.log('ready'); const turn = () => { for (let i = 0; i < 500; i++) for (const p of all) { statSync(p); realpathSync.native(p) } setImmediate(turn) }; turn()`
        const child = Bun.spawn([process.execPath, '-e', script], { stdin: 'pipe', stdout: 'pipe' })
        try {
            await child.stdout.getReader().read()
            for (const end = Date.now() + 1_000; Date.now() < end; ) {
                for (const at of [asked, told, join(vault, 'b.md')]) expect(leadsTo(at)).toBe(at)
                const list = await buildDenyPaths(vault, 'chat')
                expect(['Private/s.md', 'Open/second.md', 'Open/a.md', 'b.md'].map(p => isDeniedPath(list, p))).toEqual([true, true, false, false])
            }
        } finally {
            child.kill('SIGKILL')
            await child.exited
        }
    })
})

describe('while a script moves a folder of another vault away and back', () => {
    const setUp = () => {
        const top = away()
        const [vault, other] = [join(top, 'in/vault'), join(top, 'up/other')]
        for (const at of ['far/f.md', 'in/vault/a.md', 'up/other/Private/s.md', 'up/other/Private/deep/d.md', 'up/other/Open/o.md']) put(join(top, at), 'x')
        writeFileSync(join(vault, '.settings'), '')
        put(join(other, 'Open/own.md'), HIDDEN)
        rules(other, 'Private')
        link(join(top, 'far'), join(other, 'Private/deep/far'))
        link(top, join(vault, '.git/x'))
        register(vault, other)
        return { top, vault, other, hidden: [join(other, 'Private/s.md'), join(top, 'far/f.md'), join(other, 'Open/own.md')] }
    }
    /** Has `moved` away for the moment of the first call of `name` on a path that ends in `at`. */
    const awayDuring = (name: 'readdirSync' | 'openSync' | 'realpathSync' | 'existsSync', at: string, moved: string) => {
        const real = fs[name] as (...args: unknown[]) => unknown
        const native = name === 'realpathSync' ? fs.realpathSync.native : undefined
        const seen = { times: 0 }
        const spy = spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
            if (seen.times > 0 || !String(args[0]).endsWith(at) || !existsSync(moved)) return real(...args)
            seen.times++
            renameSync(moved, `${moved}2`)
            try {
                return real(...args)
            } finally {
                renameSync(`${moved}2`, moved)
            }
        }) as never)
        if (native) (fs.realpathSync as unknown as { native: unknown }).native = native
        spies.push(spy)
        return seen
    }
    const looks: [string, Parameters<typeof awayDuring>[0], string, string][] = [
        ['the hidden folder, as it is listed', 'readdirSync', '/other/Private', 'up/other/Private'],
        ['the hidden folder, as one in it is listed', 'readdirSync', '/Private/deep', 'up/other/Private'],
        ['a folder in it, as it is listed', 'readdirSync', '/Private/deep', 'up/other/Private/deep'],
        ['the vault, as one of its folders is listed', 'readdirSync', '/Private/deep', 'up/other'],
        ['the folder above the vault, as one is listed', 'readdirSync', '/Private/deep', 'up'],
        ['the vault, as its rules are read', 'openSync', '/other/.settings', 'up/other'],
        ['the vault, as a link in it is followed', 'realpathSync', '/deep/far', 'up/other'],
    ]
    for (const [what, name, at, moved] of looks)
        test(`the list is right, or known to be wrong: ${what}`, async () => {
            const { top, vault, hidden } = setUp()
            await settle()
            const seen = awayDuring(name, at, join(top, moved))
            const lists = [await buildDenyPaths(vault, 'chat').catch(() => null), await buildDenyPaths(vault, 'chat').catch(() => null)]
            expect(seen.times).toBe(1)
            for (const list of lists) if (list && !hidden.every(p => isDeniedPath(list, p))) expect(await changedElsewhere(list)).toBe(true)
            const last = await buildDenyPaths(vault, 'chat')
            expect(hidden.map(p => isDeniedPath(last, p))).toEqual([true, true, true])
        })

    test('a file of the inbox is known by its other name in it all the same', () => {
        const { top, vault, other } = setUp()
        put(join(vault, '.daemon/pages/p.md'), 'x')
        const st = fs.statSync(join(other, 'Private/deep/d.md'), { bigint: true })
        const seen = awayDuring('readdirSync', '/other/Private', join(top, 'up/other/Private'))
        expect(hiddenNameCheck(vault, join(vault, '.daemon/pages'))(st)).toBe(true)
        expect(seen.times).toBe(1)
    })

    test('a folder that is shut while it is looked at again counts as moved, and is no error', async () => {
        const { vault, other } = setUp()
        const real = fs.statSync as (...args: unknown[]) => unknown
        let times = 0
        const spy = spyOn(fs, 'statSync').mockImplementation(((...args: unknown[]) => {
            if (args[0] === join(other, 'Private') && ++times === 3) throw Object.assign(new Error('shut'), { code: 'EACCES' })
            return real(...args)
        }) as never)
        spies.push(spy)
        const list = await buildDenyPaths(vault, 'chat')
        expect([times > 3, await changedElsewhere(list)]).toEqual([true, false])
    })

    test('what is no folder, or has a name that is no text, does not have it looked at again each time', async () => {
        const { vault, other } = setUp()
        if (process.platform === 'linux') writeFileSync(odd(join(other, 'Private')), 'x')
        if (process.platform !== 'win32') link('/dev/null', join(other, 'Private/null'))
        await buildDenyPaths(vault, 'chat')
        const real = fs.readdirSync as (...args: unknown[]) => unknown
        let times = 0
        const spy = spyOn(fs, 'readdirSync').mockImplementation(((...args: unknown[]) => {
            if (args[0] === join(other, 'Private') && !(args[1] as { encoding?: string })?.encoding) times++
            return real(...args)
        }) as never)
        spies.push(spy)
        for (let i = 0; i < 3; i++) await buildDenyPaths(vault, 'chat')
        expect(times).toBe(0)
    })

    for (const moved of ['up/other', 'up', 'up/other/Private'])
        test(`and so it is over and over: ${moved}`, async () => {
            const { top, vault, hidden } = setUp()
            const [here, there] = [join(top, moved), join(top, `${moved}2`)]
            const script = `const { renameSync } = require('node:fs'); const wait = ms => { for (const end = performance.now() + Math.random() * ms; performance.now() < end; ); }; process.stdin.on('data', () => process.exit(0)); console.log('ready'); const turn = () => { for (const end = performance.now() + 5; performance.now() < end; ) { renameSync(${JSON.stringify(here)}, ${JSON.stringify(there)}); wait(0.6); renameSync(${JSON.stringify(there)}, ${JSON.stringify(here)}); wait(1.5) } setImmediate(turn) }; turn()`
            for (let i = 0; i < 8; i++) {
                const child = Bun.spawn([process.execPath, '-e', script], { stdin: 'pipe', stdout: 'pipe' })
                const lists = []
                try {
                    await child.stdout.getReader().read()
                    for (let n = 0; n < 5; n++) lists.push(await buildDenyPaths(vault, 'chat').catch(() => null))
                    child.stdin.write('end')
                    child.stdin.flush()
                    await child.exited
                } finally {
                    child.kill('SIGKILL')
                }
                for (const list of lists) if (list && !hidden.every(p => isDeniedPath(list, p))) expect(await changedElsewhere(list)).toBe(true)
            }
        }, 20_000)
})
