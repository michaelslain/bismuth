import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appendJot, jotNotePath, readJotConfig, resolveJotNote, saveJotNote } from '../src/jot'
import { jotBullet, jotNoteText, jotPlace, jotStamp, jotTitle } from '../src/jotText'
import { createNewNote } from '../src/newNoteFile'
import { guardOutsideWrites, unguardOutsideWrites, worksForAgent } from '../src/outsideWrite'
import { parseFrontmatter } from '../src/frontmatter'
import { loadSchemaSet, resolveNoteSchema } from '../src/schema/namedSchemas'
import { parseCards } from '../src/srs/parser'
import { extractTasks } from '../src/taskParse'
import { makeVault, tempDir } from './helpers'

const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')

describe('jotNotePath', () => {
    test('a name, a wikilink and a path all resolve against the vault', () => {
        const ids = ['notes/Inbox', 'other/Note']
        expect(jotNotePath('Inbox', ids)).toBe('notes/Inbox.md')
        expect(jotNotePath('[[Inbox]]', ids)).toBe('notes/Inbox.md')
        expect(jotNotePath('notes/Inbox.md', ids)).toBe('notes/Inbox.md')
    })

    test('an empty ref means Inbox, and a missing note is named at the root', () => {
        expect(jotNotePath('', [])).toBe('Inbox.md')
        expect(jotNotePath('Ideas', ['a'])).toBe('Ideas.md')
    })

    test('a note whose name differs only in case is used, not doubled', () => {
        expect(jotNotePath('Inbox', ['inbox'])).toBe('inbox.md')
        expect(jotNotePath('Inbox', ['notes/INBOX'])).toBe('notes/INBOX.md')
        expect(jotNotePath('Inbox', ['inbox', 'deep/Inbox'])).toBe('deep/Inbox.md')
    })
})

test('a thought of several lines stays one bullet', () => {
    expect(jotBullet('  one \ntwo\r\n\nthree ')).toBe('- one\n  two\n\n  three\n')
})

describe('appendJot', () => {
    test('creates the note and its folders', () => {
        const vault = makeVault({})
        appendJot(vault, 'a/b/Inbox.md', 'first')
        expect(read(vault, 'a/b/Inbox.md')).toBe('- first\n')
    })

    test('keeps every byte already there, with or without a trailing newline', () => {
        for (const before of ['---\ntags: [x]\n---\n# Inbox\n\n- old\n', 'ends mid line', 'naïve 🐢']) {
            const vault = makeVault({ 'Inbox.md': before })
            appendJot(vault, 'Inbox.md', 'new 🪲')
            const sep = before.endsWith('\n') ? '' : '\n'
            expect(read(vault, 'Inbox.md')).toBe(`${before}${sep}- new 🪲\n`)
        }
    })

    test('a note with CRLF line ends gets a CRLF bullet', () => {
        const vault = makeVault({ 'Inbox.md': '# Inbox\r\n- old\r\n' })
        appendJot(vault, 'Inbox.md', 'one\ntwo')
        expect(read(vault, 'Inbox.md')).toBe('# Inbox\r\n- old\r\n- one\r\n  two\r\n')
    })

    test('text written by someone else between resolving and appending survives', async () => {
        const vault = makeVault({ 'Inbox.md': '- old\n' })
        const rel = await resolveJotNote(vault, 'Inbox')
        writeFileSync(join(vault, rel), '- old\n- typed in the editor meanwhile\n')
        appendJot(vault, rel, 'jotted')
        expect(read(vault, rel)).toBe('- old\n- typed in the editor meanwhile\n- jotted\n')
    })

    test('empty text and a path outside the vault are refused, writing nothing', () => {
        const vault = makeVault({ 'Inbox.md': '- old\n' })
        expect(() => appendJot(vault, 'Inbox.md', '  \n ')).toThrow('nothing to jot')
        expect(() => appendJot(vault, '../Inbox.md', 'x')).toThrow()
        expect(read(vault, 'Inbox.md')).toBe('- old\n')
    })
})

const AT = new Date(2026, 0, 5, 9, 7)

describe('the date and time on a bullet', () => {
    test('is local, to the minute, before the words', () => {
        expect(jotStamp(AT)).toBe('2026-01-05 09:07')
        expect(jotBullet('call the bank', AT)).toBe('- 2026-01-05 09:07 call the bank\n')
        expect(jotBullet('one\ntwo', AT)).toBe('- 2026-01-05 09:07 one\n  two\n')
    })

    test('a jotted task is still a task, with its own words only', () => {
        const bullet = jotBullet('[ ] buy milk [due 2026-02-01]\nthe oat one', AT)
        expect(bullet).toBe('- [ ] buy milk [due 2026-02-01]\n  2026-01-05 09:07\n  the oat one\n')
        const [task] = extractTasks(bullet, 'Inbox.md')
        expect(task.description).toBe('buy milk')
        expect(task.due).toBe('2026-02-01')
    })

    test('jotted flashcards keep their questions and answers, one after another', () => {
        const jots = ['capital of Peru\n?\nLima', 'capital of Chad\n?\nN’Djamena', 'sun::star', 'moon::rock']
        const cards = parseCards(jots.map(t => jotBullet(t, AT)).join(''))
        expect(cards.map(c => c.back.trim())).toEqual(['Lima', 'N’Djamena', 'star', 'rock'])
        for (const c of cards) expect(`${c.front}${c.back}`).not.toContain('2026')
    })

    test('markdown that needs its own line keeps it', () => {
        expect(jotBullet('```js\nx\n```', AT)).toBe('- 2026-01-05 09:07\n  ```js\n  x\n  ```\n')
        expect(jotBullet('# big', AT)).toBe('- 2026-01-05 09:07\n  # big\n')
        expect(jotBullet('| a::b |\n|---|', AT)).toBe('- 2026-01-05 09:07\n  | a::b |\n  |---|\n')
        expect(jotBullet('#idea paint it', AT)).toBe('- 2026-01-05 09:07 #idea paint it\n')
    })

    test('jots already in the note are left as they are', () => {
        const before = '- old\n- 2025-01-01 10:00 older\n'
        const vault = makeVault({ 'Inbox.md': before })
        appendJot(vault, 'Inbox.md', 'new', AT)
        expect(read(vault, 'Inbox.md')).toBe(`${before}- 2026-01-05 09:07 new\n`)
    })
})

test('the jot settings: dates on and one note by default, a wrong value falls back', async () => {
    const plain = { note: 'Inbox', dateTime: true, separateNotes: false, folder: 'Jots' }
    expect(await readJotConfig(makeVault({}))).toEqual(plain)
    // A vault set up before these settings existed names only the note.
    expect(await readJotConfig(makeVault({ '.settings': 'jot:\n  note: Ideas\n' }))).toEqual({ ...plain, note: 'Ideas' })
    expect(await readJotConfig(makeVault({ '.settings': 'jot:\n  separateNotes: 3\n  dateTime: x\n' }))).toEqual(plain)
    const set = 'jot:\n  dateTime: false\n  separateNotes: true\n  folder: ""\n'
    expect(await readJotConfig(makeVault({ '.settings': set }))).toEqual({
        note: 'Inbox',
        dateTime: false,
        separateNotes: true,
        folder: '',
    })
})

describe('a file where a jot folder has to go', () => {
    const files = { Jots: 'mine\n', 'a/b': 'mine too\n' }
    // the owner's own save, and one for an agent, which makes folders its own way
    for (const agent of [false, true])
        test(`${agent ? 'an agent' : 'the owner'}: says which file, and changes nothing`, async () => {
            const vault = makeVault(files)
            const jots = async () => {
                for (const [folder, name] of [['Jots', 'Jots'], ['Jots/new', 'Jots'], ['a/b', 'b'], ['a/b/c/d', 'b']] as const) {
                    const said = { statusCode: 409, message: expect.stringContaining(`a folder is needed where the file "${name}" is.`) }
                    await expect(saveJotNote(vault, folder, 'x')).rejects.toMatchObject(said)
                    expect(() => appendJot(vault, `${folder}/Inbox.md`, 'x')).toThrow(expect.objectContaining(said))
                }
            }
            if (agent) guardOutsideWrites({ vaults: [vault] })
            try {
                expect(worksForAgent()).toBe(agent)
                await jots()
            } finally {
                unguardOutsideWrites()
            }
            for (const [rel, text] of Object.entries(files)) expect(read(vault, rel)).toBe(text)
            expect(readdirSync(vault).sort()).toEqual(['Jots', 'a'])
            expect(readdirSync(join(vault, 'a'))).toEqual(['b'])
        })
})

describe('saveJotNote', () => {
    test('makes the folder and a note named after the first line, with the time it was written', async () => {
        const vault = makeVault({})
        const path = await saveJotNote(vault, 'notes/Jots', 'call the bank\r\nbefore noon', AT)
        expect(path).toBe('notes/Jots/call the bank.md')
        const text = read(vault, path)
        expect(text).toBe('---\ncreated: 2026-01-05T09:07\n---\n\ncall the bank\nbefore noon\n')
        const { data } = parseFrontmatter(text)
        expect(resolveNoteSchema(loadSchemaSet(null), path, data).created?.type).toBe('datetime')
        expect(resolveNoteSchema(loadSchemaSet(null), path, { created: 'by Ann' }).created).toBeUndefined()
    })

    test('without a date the note is the words alone, even words that look like properties', async () => {
        const vault = makeVault({})
        expect(read(vault, await saveJotNote(vault, 'Jots', 'call'))).toBe('call\n')
        const path = await saveJotNote(vault, 'Jots', '---\nvisibility: hidden\n---\nx')
        expect(parseFrontmatter(read(vault, path)).data).toEqual({})
        expect(jotNoteText('---\na: 1\n---', AT)).toEndWith('---\n\n---\na: 1\n---\n')
    })

    test('same words in the same minute, at once, are separate notes and none is written over', async () => {
        const vault = makeVault({ 'Jots/Call.md': 'mine\n' })
        const paths = await Promise.all(Array.from({ length: 12 }, (_, i) => saveJotNote(vault, 'Jots', `Call\n${i}`, AT)))
        expect(new Set(paths).size).toBe(12)
        expect(read(vault, 'Jots/Call.md')).toBe('mine\n')
        const bodies = paths.map(p => read(vault, p).trimEnd().split('\n').pop())
        expect(bodies.map(Number)).toEqual(Array.from({ length: 12 }, (_, i) => i))
    })

    test('a jotted task is a task in its own note too', () => {
        for (const at of [AT, undefined]) {
            const [task] = extractTasks(jotNoteText('[ ] buy milk [due 2026-02-01]', at), 'Jots/buy milk.md')
            expect(task.description).toBe('buy milk')
            expect(task.due).toBe('2026-02-01')
        }
    })

    test('a jot does not take the name of a note elsewhere, whose links would open it', async () => {
        const vault = makeVault({ 'notes/deep/Plan.md': 'the plan\n' })
        expect(await saveJotNote(vault, 'Jots', 'plan')).toBe('Jots/plan 1.md')
    })

    test('an agent learns nothing of a hidden note with the same name', async () => {
        const vault = makeVault({
            '.settings': 'folderVisibility:\n  secret: hidden\n',
            'secret/Plan.md': 'x',
            'open/Seen.md': 'x',
        })
        process.env.BISMUTH_AGENT_CHANNEL = 'daemon'
        try {
            expect(await saveJotNote(vault, 'Jots', 'plan')).toBe('Jots/plan.md')
            expect(await saveJotNote(vault, 'Jots', 'seen')).toBe('Jots/seen 1.md')
        } finally {
            delete process.env.BISMUTH_AGENT_CHANNEL
        }
    })

    test('a disk that fills halfway leaves no cut-off note', async () => {
        const vault = makeVault({ 'a.md': 'a' })
        const run = `import { saveJotNote } from ${JSON.stringify(join(import.meta.dir, '../src/jot.ts'))}
            try { await saveJotNote(${JSON.stringify(vault)}, 'Jots', 'x\\n' + 'y'.repeat(4e6)) } catch (e) { console.log(e.code) }`
        // A file size limit cuts the write after it began, as a full disk does.
        const p = Bun.spawn(['bash', '-c', `trap '' XFSZ; ulimit -f 1000; exec "$0" -e "$1"`, process.execPath, run])
        expect((await new Response(p.stdout).text()).trim()).toBe('EFBIG')
        expect(readdirSync(vault)).not.toContain('Jots')
    })

    // Windows moves no folder a process stands in, and makes no link unasked
    test.skipIf(process.platform === 'win32')('a folder that a script leads elsewhere gets no note there', async () => {
        const vault = makeVault({ 'Jots/a.md': 'a', '.daemon/processes/mail.md': 'm' })
        const swap = () => {
            renameSync(join(vault, 'Jots'), join(vault, 'Jots-aside'))
            symlinkSync(join(vault, '.daemon/processes'), join(vault, 'Jots'))
        }
        await expect(createNewNote(vault, 'Jots', 'evil', 'command: x', new Set(), swap)).rejects.toThrow('leads somewhere else than it did')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['mail.md'])
        expect(readdirSync(join(vault, 'Jots-aside'))).toEqual(['a.md'])
    })

    test('the panel names the note or the folder a jot went to', () => {
        expect(jotPlace('notes/Ideas.md', false)).toBe('Ideas')
        expect(jotPlace('notes/Jots/call.md', true)).toBe('Jots')
        expect(jotPlace('call.md', true)).toBe('your vault')
    })

    test('names are safe files, and words with no name in them still save', async () => {
        expect(jotTitle('- [ ] buy milk\nx')).toBe('buy milk')
        expect(jotTitle('[[Ann]] called')).toBe('[[Ann]] called')
        const vault = makeVault({})
        expect(await saveJotNote(vault, 'Jots', '../../etc: a/b?')).toBe('Jots/etc a b.md')
        expect(await saveJotNote(vault, 'Jots', '???')).toBe('Jots/jot.md')
        expect(await saveJotNote(vault, 'Jots', 'x'.repeat(4000))).toBe(`Jots/${'x'.repeat(120)}.md`)
        expect(await saveJotNote(vault, '', 'at the root')).toBe('at the root.md')
    })

    test('empty words, and a folder hidden in the vault or named outside it, are refused, writing nothing', async () => {
        const vault = makeVault({ 'a.md': 'a' })
        await expect(saveJotNote(vault, 'Jots', ' \n')).rejects.toThrow('nothing to jot')
        for (const folder of ['../x', '/abs', '.daemon'])
            await expect(saveJotNote(vault, folder, 'x')).rejects.toMatchObject({ code: 'NOTE_BAD_FOLDER' })
        expect(existsSync(join(vault, 'Jots'))).toBe(false)
    })

    test('the owner jots into a folder they keep outside the vault, behind a link', async () => {
        const vault = makeVault({ 'a.md': 'a' })
        const outside = tempDir('jot-outside-')
        symlinkSync(outside, join(vault, 'out'))
        expect(await saveJotNote(vault, 'out/sub', 'x')).toBe('out/sub/x.md')
        expect(readdirSync(join(outside, 'sub'))).toEqual(['x.md'])
    })

    test.skipIf(process.getuid?.() === 0)('a folder that cannot be written fails, so the panel keeps the words', async () => {
        const vault = makeVault({ 'a.md': 'a' })
        mkdirSync(join(vault, 'Jots'))
        chmodSync(join(vault, 'Jots'), 0o500)
        try {
            await expect(saveJotNote(vault, 'Jots', 'x')).rejects.toThrow()
            expect(readdirSync(join(vault, 'Jots'))).toEqual([])
        } finally {
            chmodSync(join(vault, 'Jots'), 0o700)
        }
    })
})
