// The lines an agent in a terminal tab wrote with its own file tools, as its hook tells them to `POST /relay/tool-write`.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AI_LINES_DIR } from '../src/aiLines/place'
import { aiLinesOf } from '../src/aiLines/spans'
import { readLedger } from '../src/aiLines/store'
import { getParsedNotes } from '../src/parsedNotes'
import { createServer } from '../src/server'
import { makeVault, tempDir } from './helpers'

const TOKEN = 'tool-write-token'
let vault: string
let server: ReturnType<typeof createServer>
beforeAll(() => {
    vault = makeVault({ '.settings': '', 'long.md': '# Trip\n\nWe leave on the first train.\nBring the red tent.\n' })
    server = createServer({ vault, port: 0, ownerToken: TOKEN })
})
afterAll(() => server.stop(true))

const put = (rel: string, text: string) => {
    mkdirSync(join(vault, rel, '..'), { recursive: true })
    writeFileSync(join(vault, rel), text)
}
const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://localhost:${server.port}/relay/tool-write`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bismuth-token': TOKEN, ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
    }).then(r => r.status)
const marked = (rel: string) => {
    const text = readFileSync(join(vault, rel), 'utf8')
    return aiLinesOf(readLedger(vault, rel), text).map(l => `${text.split(/\r?\n/)[l.line - 1]} | ${l.source.by}`)
}
const ledgers = () => (existsSync(join(vault, AI_LINES_DIR)) ? readdirSync(join(vault, AI_LINES_DIR)).length : 0)
/** What Claude Code's Edit and Write answer. */
const edit = (rel: string, originalFile: string | null, oldString: string, newString: string, replaceAll = false) => ({
    path: join(vault, rel),
    cwd: vault,
    response: { filePath: join(vault, rel), oldString, newString, originalFile, replaceAll, userModified: false },
})
const write = (rel: string, originalFile: string | null, content: string) => ({
    path: join(vault, rel),
    cwd: vault,
    response: { type: originalFile === null ? 'create' : 'update', filePath: join(vault, rel), content, originalFile },
})

test('an edit marks the lines it put in, and no other', async () => {
    put('a.md', 'mine\r\nfrom the agent\r\nmine too\r\n')
    expect(await post(edit('a.md', 'mine\nmine too\n', 'mine too', 'from the agent\nmine too'))).toBe(200)
    expect(marked('a.md')).toEqual(['from the agent | ai'])
})

test('what the person wrote before the hook was heard stays theirs', async () => {
    put('b.md', 'I wrote this meanwhile\nmine\nfrom the agent\n')
    expect(await post(edit('b.md', 'mine\n', 'mine\n', 'mine\nfrom the agent\n'))).toBe(200)
    expect(marked('b.md')).toEqual(['from the agent | ai'])
})

test('an edit of every place marks each', async () => {
    put('c.md', 'cats purr loudly\nmine\ncats purr loudly\n')
    expect(await post(edit('c.md', 'dogs\nmine\ndogs\n', 'dogs', 'cats purr loudly', true))).toBe(200)
    expect(marked('c.md')).toEqual(['cats purr loudly | ai', 'cats purr loudly | ai'])
})

test('a whole write marks what is new in it, and a new note is all its own', async () => {
    put('d.md', 'mine\nsomething new entirely\n')
    expect(await post(write('d.md', 'mine\n', 'mine\nsomething new entirely\n'))).toBe(200)
    expect(marked('d.md')).toEqual(['something new entirely | ai'])
    put('sub/e.md', 'all of it\nis new\n')
    expect(await post({ ...write('sub/e.md', null, 'all of it\nis new\n'), path: 'e.md', cwd: join(vault, 'sub') })).toBe(200)
    expect(marked('sub/e.md')).toEqual(['all of it | ai', 'is new | ai'])
})

test('a new note that copies one of the person is not marked but for what was added', async () => {
    // the server keeps the text of a note that has stood a while
    utimesSync(join(vault, 'long.md'), new Date('2026-01-01'), new Date('2026-01-01'))
    await getParsedNotes(vault, ['long.md'])
    const text = readFileSync(join(vault, 'long.md'), 'utf8')
    put('copy.md', `${text}Added by the agent.\n`)
    expect(await post(write('copy.md', null, `${text}Added by the agent.\n`))).toBe(200)
    expect(marked('copy.md')).toEqual(['Added by the agent. | ai'])
})

test('a copy of a note saved a moment ago is not marked, and a new note in a hidden folder is', async () => {
    put('.settings', 'folderVisibility:\n  Private: hidden\n')
    put('fresh.md', 'The person typed this just now.\n')
    put('fresh copy.md', 'The person typed this just now.\n')
    expect(await post(write('fresh copy.md', null, 'The person typed this just now.\n'))).toBe(200)
    expect(marked('fresh copy.md')).toEqual([])
    put('Private/plan.md', 'a plan of the agent\n')
    expect(await post(write('Private/plan.md', null, 'a plan of the agent\n'))).toBe(200)
    expect(marked('Private/plan.md')).toEqual(['a plan of the agent | ai'])
    put('Private/diary.md', 'The person wrote this in private.\n')
    put('Private/diary copy.md', 'The person wrote this in private.\n')
    expect(await post(write('Private/diary copy.md', null, 'The person wrote this in private.\n'))).toBe(200)
    expect(marked('Private/diary copy.md')).toEqual([])
    // the marks of a note that agents see tell nothing of a hidden one
    put('guess.md', 'The person wrote this in private.\n')
    expect(await post(write('guess.md', null, 'The person wrote this in private.\n'))).toBe(200)
    expect(marked('guess.md')).toEqual(['The person wrote this in private. | ai'])
    put('.settings', '')
})

test('nothing is marked where the text before is not known, or for a file that is not a note of the vault', async () => {
    const before = ledgers()
    put('f.md', 'whose is this\n')
    put('.daemon/memory/g.md', 'a memory\n')
    put('h.txt', 'text\n')
    const outside = join(tempDir('bismuth-toolwrite-'), 'o.md')
    writeFileSync(outside, 'elsewhere\n')
    symlinkSync(outside, join(vault, 'link.md'))
    const calls = [
        { ...write('f.md', 'x', 'whose is this\n'), response: { type: 'update', content: 'whose is this\n', originalFile: null } },
        { ...write('f.md', 'x', 'whose is this\n'), response: { type: 'update', content: 'whose is this\n' } },
        edit('f.md', 'another text\n', 'not in it', 'whose is this'),
        edit('f.md', null, 'was', 'whose is this'),
        // the person changed it before they accepted it
        { ...write('f.md', 'x', ''), response: { ...write('f.md', 'x\n', 'whose is this\n').response, userModified: true } },
        write('.daemon/memory/g.md', null, 'a memory\n'),
        write('h.txt', null, 'text\n'),
        write('gone.md', null, 'gone\n'),
        write('link.md', null, 'elsewhere\n'),
        { ...write('f.md', null, 'elsewhere\n'), path: outside },
        { ...write('f.md', null, 'whose is this\n'), path: 'f.md', cwd: 'somewhere' },
    ]
    for (const call of calls) expect(await post(call)).toBe(200)
    expect(ledgers()).toBe(before)
})

test('only the person’s own hooks tell, and a body that cannot be read is refused', async () => {
    const before = ledgers()
    put('i.md', 'mine\n')
    const call = write('i.md', null, 'mine\n')
    expect(await post(call, { 'x-bismuth-token': '' })).toBe(401)
    expect(await post(call, { 'x-bismuth-channel': 'chat' })).toBe(403)
    expect(await post({ path: join(vault, 'i.md') })).toBe(400)
    expect(await post({ ...call, response: 'done' })).toBe(400)
    expect(await post('{"path":')).toBeGreaterThanOrEqual(400)
    expect(ledgers()).toBe(before)
})
