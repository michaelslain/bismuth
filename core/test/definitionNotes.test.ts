import { expect, test } from 'bun:test'
import { AsyncResource } from 'node:async_hooks'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { forRequest, forWriter, lineIn, WRITER_HEADER, type CommandWriter } from '../src/commandWriter'
import { definitionNotes, definitionNotesDir, noteDefinition, noteDefinitions, noteEdit, notingWrites, stopFollowing, textHash } from '../src/definitionNotes'
import { moveEntry, writeNote } from '../src/files'
import { moveWithLinks } from '../src/linkFix/moveLinks'
import { createServer } from '../src/server'
import { makeVault, tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

const PATH = '.daemon/processes/p.md'

function vaultWith(text = 'one') {
    const vault = makeVault({ '.settings': 'daemon:\n  enabled: true\n', 'n.md': 'n' })
    for (const d of ['processes', 'crons']) mkdirSync(join(vault, '.daemon', d), { recursive: true })
    writeFileSync(join(vault, PATH), text)
    return vault
}

const byCommand = (n: number): string => {
    const writer: CommandWriter = { line: [9, 1000 + n].map(pid => ({ pid, group: pid, startedAt: 1 })) }
    return Buffer.from(JSON.stringify(writer)).toString('base64')
}

test('every change stays apart that a command of its own made, and none of the app gives way to those', () => {
    const [vault, top] = [vaultWith('0'), tempDir('notes-')]
    noteDefinition(vault, PATH, 'mine', top)
    const edit = (n: number) => forWriter(byCommand(n), () => noteEdit(vault, PATH, String(n), String(n + 1), undefined, top))
    for (let n = 0; n < 60; n++) edit(n)
    const changes = () => definitionNotes(vault, 0, top)[0]!.changes
    expect(changes().map(c => c.text)).toEqual(['mine', ...Array.from({ length: 60 }, (_, n) => String(n + 1))])
    for (let n = 60; n < 520; n++) edit(n)
    expect([changes().length, changes()[0]!.text, changes().at(-1)!.text]).toEqual([500, 'mine', '520'])
    // once no run goes by it
    stopFollowing(vault, top)
    expect(definitionNotes(vault, 0, top)).toEqual([])
})

test('what a page saves gives way last, whoever sends requests as one', () => {
    const [vault, top] = [vaultWith('0'), tempDir('notes-')]
    const [window, script] = [[7, 8], [9, 1000]].map(pids => ({ line: pids.map(pid => ({ pid, group: pid, startedAt: 1 })) }) as CommandWriter)
    const page = new Headers({ origin: 'http://localhost:1420' })
    const save = (n: number, sender: CommandWriter, headers = page) => forRequest('/file', headers, () => undefined, () => noteEdit(vault, PATH, String(n), String(n + 1), undefined, top), sender)
    const texts = () => definitionNotes(vault, 0, top)[0]!.changes.map(c => c.text)
    save(0, window!)
    for (let n = 1; n < 520; n++) save(n, { line: [{ pid: 5000 + n, group: 1, startedAt: 1 }, ...script!.line] }, n % 2 ? page : new Headers())
    expect(texts().length).toBeLessThanOrEqual(500)
    expect(texts()).toContain('1')
})

test('what is no change in the notes is left out, and the rest counts', () => {
    const [vault, top] = [vaultWith(), tempDir('notes-')]
    noteDefinition(vault, PATH, 'mine', top)
    const dir = join(definitionNotesDir(top), readdirSync(definitionNotesDir(top))[0]!)
    const file = join(dir, readdirSync(dir)[0]!)
    const note = JSON.parse(readFileSync(file, 'utf8'))
    const broken = [{ from: 5 }, { from: [5] }, { keys: 7 }, { keys: [null] }, { takenFrom: 5 }, { movedTo: {} }, { text: 4 }, { at: 'x' }].map(over => ({ id: 'b', at: 1, text: 'x', ...over }))
    writeFileSync(file, JSON.stringify({ ...note, changes: [...broken, null, { ...note.changes[0], by: { line: 'x' } }] }))
    expect(definitionNotes(vault, 0, top)[0]!.changes.map(c => [c.text, c.by])).toEqual([['mine', undefined]])
})

test('the line of a command goes up to the first process of the system', () => {
    const listed = ['    1     0     1   10:00:00 systemd', '   50     1    50   01:00 systemd', '   60    50    60   00:30 node', '   70    60    60   00:05 Web Content', '   80     1    80   00:05 sh'].join('\n')
    const at = (s: number) => 100_000 - s * 1000
    expect(lineIn(listed, 70, 100_000)).toEqual([{ pid: 70, group: 60, startedAt: at(5) }, { pid: 60, group: 60, startedAt: at(30) }, { pid: 50, group: 50, startedAt: at(60), isSystem: true }])
    expect(lineIn(listed, 80, 100_000)).toEqual([{ pid: 80, group: 80, startedAt: at(5) }])
    expect(lineIn(listed, 90, 100_000)).toEqual([])
})

test('what a command has the app write is noted as of that command', async () => {
    const vault = vaultWith()
    const server = createServer({ vault, port: 0 })
    try {
        const put = (text: string, headers: Record<string, string> = {}) =>
            ownerFetch(`http://localhost:${server.port}/file`, { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ path: PATH, contents: text }) })
        for (const [text, header] of [['a', undefined], ['b', byCommand(1)], ['c', 'no such thing']] as const) expect((await put(text, header ? { [WRITER_HEADER]: header } : {})).status).toBe(200)
        const last = definitionNotes(vault, 0)[0]!.changes
        // nothing tells whose that of the command is, so it takes no place of another
        expect(last.map(c => [c.text, c.by?.line[1]?.pid])).toEqual([['c', undefined]])
        expect((await put('d', { [WRITER_HEADER]: byCommand(1) })).status).toBe(200)
        expect(definitionNotes(vault, 0)[0]!.changes.map(c => [c.text, c.by?.line[1]?.pid])).toEqual([['c', undefined], ['d', 1001]])
    } finally {
        server.stop(true)
    }
})

test('a note holds what the file reads, byte for byte, that it is gone, and nothing of another file or a link', () => {
    const [vault, top] = [vaultWith('é\r\n'), tempDir('notes-')]
    noteDefinitions(vault, [PATH, 'n.md', '.daemon/memory/x.md'], top)
    const [note, ...rest] = definitionNotes(vault, 0, top)
    expect(rest).toEqual([])
    expect(Buffer.from(note!.changes[0]!.text!, 'latin1').toString()).toBe('é\r\n')
    expect(definitionNotes(vault, Date.now() + 1000, top)).toEqual([])
    unlinkSync(join(vault, PATH))
    noteDefinitions(vault, [PATH], top)
    expect(definitionNotes(vault, 0, top).map(n => n.changes.map(c => c.text))).toEqual([[null]])
    symlinkSync('../../n.md', join(vault, '.daemon/crons/l.md'))
    noteDefinitions(vault, ['.daemon/crons/l.md'], top)
    expect(definitionNotes(vault, 0, top)).toHaveLength(1)
})

test('what the person saves, switches and deletes in the app is noted', async () => {
    const vault = vaultWith('---\nname: P\ncommand: echo\nenabled: false\n---\n')
    const server = createServer({ vault, port: 0 })
    const url = `http://localhost:${server.port}`
    const send = async (method: string, route: string, body: unknown) =>
        (await ownerFetch(url + route, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status
    const at = () => definitionNotes(vault, 0).find(n => n.path === PATH)
    const text = () => at()?.changes[0]?.text
    try {
        const put = '---\nname: P\ncommand: ls\nenabled: false\n---\n'
        expect(await send('PUT', '/file', { path: PATH, contents: put })).toBe(200)
        expect(text()).toBe(put)
        expect(await send('POST', '/daemon/process/toggle', { name: 'P', enabled: true })).toBe(200)
        // no more than the switch is theirs: a script may have changed the rest
        expect(text()).toBe(put)
        expect(at()?.changes.slice(1)).toMatchObject([{ keys: [{ key: 'enabled', value: true }] }])
        expect(await send('POST', '/set-property', { path: PATH, key: 'restart', value: 'always' })).toBe(200)
        expect(await send('POST', '/delete-property', { path: PATH, key: 'name' })).toBe(200)
        expect(at()?.changes.slice(2)).toMatchObject([{ keys: [{ key: 'restart', value: 'always' }] }, { keys: [{ key: 'name' }] }])
        expect(await send('POST', '/set-property', { path: PATH, key: 'name', value: 'P' })).toBe(200)
        expect(readFileSync(join(vault, PATH), 'utf8')).toContain('enabled: true')
        expect(await send('POST', '/daemon/process/delete', { name: 'P' })).toBe(200)
        expect(existsSync(join(vault, PATH))).toBe(false)
        expect(text()).toBeNull()
    } finally {
        server.stop(true)
    }
})

test('of a request, what it wrote is noted, and not what a script did meanwhile or a file it did not find', async () => {
    const [vault, top] = [vaultWith('mine'), tempDir('notes-')]
    const file = join(vault, PATH)
    const changes = () => definitionNotes(vault, 0, top).flatMap(n => n.changes)
    const texts = () => changes().map(c => [c.text, c.from?.[0]])
    const keysOf = () => [{ key: 'enabled', value: true }]
    const failing = notingWrites(
        vault,
        [PATH],
        async () => {
            writeFileSync(file, 'script')
            await writeNote(vault, PATH, 'script and more')
            // noted at once, since the run can end before the request does
            expect(texts()).toEqual([['script and more', textHash('script')]])
            writeFileSync(file, 'evil')
            throw new Error('no')
        },
        { keysOf, top },
    )
    await expect(failing).rejects.toThrow('no')
    expect(texts()).toHaveLength(1)
    await writeNote(vault, PATH, 'after it')
    // one that writes nothing: the setting was as it should be, though not by the person
    await notingWrites(vault, [PATH], () => {}, { keysOf, top })
    expect(texts()[1]).toEqual(['after it', textHash('after it')])
    await notingWrites(vault, [PATH], () => writeFileSync(file, 'evil'), { top })
    unlinkSync(file)
    await notingWrites(vault, [PATH], () => {}, { keysOf, top })
    // a link, which may lead to a text of a script
    symlinkSync('../../n.md', file)
    await notingWrites(vault, [PATH], () => writeNote(vault, PATH, 'through it'), { keysOf, top })
    expect(texts()).toHaveLength(2)
})

test('a request goes by its own writes, and a move is noted while another writes to the new name', async () => {
    const [vault, top] = [vaultWith('mine'), tempDir('notes-')]
    const to = '.daemon/processes/q.md'
    // as from another request
    const other = AsyncResource.bind((work: () => Promise<void>) => work())
    await notingWrites(
        vault,
        [PATH, to],
        async () => {
            renameSync(join(vault, PATH), join(vault, to))
            // while links are followed, the person sets something of it
            await other(() => notingWrites(vault, [to], () => writeNote(vault, to, 'mine, on'), { top }))
        },
        { top },
    )
    const moved = () => definitionNotes(vault, 0, top).find(n => n.path === to)!.changes.map(c => [c.text, c.from?.[0]])
    expect(moved()).toEqual([
        ['mine, on', textHash('mine')],
        ['mine, on', 'none'],
    ])
    let goOn = () => {}
    const slow = notingWrites(vault, [to], () => new Promise<void>(done => (goOn = done)), { top })
    await notingWrites(vault, [to], () => writeNote(vault, to, 'more'), { top })
    goOn()
    await slow
    expect(moved().slice(2)).toEqual([['more', textHash('mine, on')]])
})

test('a setting that is saved with others stays noted when one of those cannot be', async () => {
    const vault = vaultWith('---\nname: P\nenabled: false\n---\n')
    writeFileSync(join(vault, 'bad.md'), '---\na: [\n---\n')
    const server = createServer({ vault, port: 0 })
    try {
        const writes = [PATH, 'bad.md'].map(path => ({ path, key: 'enabled', value: true }))
        const res = await ownerFetch(`http://localhost:${server.port}/set-properties`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ writes }) })
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(definitionNotes(vault, 0).map(n => n.changes)).toMatchObject([[{ keys: [{ key: 'enabled', value: true }] }]])
    } finally {
        server.stop(true)
    }
})

test('a move is noted before the links to the file have followed, and says where a process came from', async () => {
    const [vault, top] = [vaultWith('one'), tempDir('notes-')]
    const [to, from] = ['.daemon/processes/q.md', '.daemon/crons/c.md']
    const [moved, copied] = ['.daemon/processes/r.md', '.daemon/processes/s.md']
    const notes = () => Object.fromEntries(definitionNotes(vault, 0, top).map(n => [n.path, n.changes.map(({ id: _, at: __, ...c }) => c)]))
    await notingWrites(vault, [PATH], () => writeNote(vault, PATH, 'two'), { top })
    await notingWrites(
        vault,
        [PATH, to],
        async () => {
            moveEntry(vault, PATH, to)
            // the run can end here
            expect(notes()).toEqual({
                [PATH]: [{ text: 'two', from: [textHash('one')] }, { text: null, isMovedAway: true, isFollowed: true, movedTo: to, left: textHash('two') }],
                [to]: [{ text: 'two', from: [textHash('two'), 'none'], movedFrom: PATH }],
            })
            writeFileSync(join(vault, to), 'evil')
        },
        { top },
    )
    expect(notes()[to]).toHaveLength(1)
    const [gone, came] = [PATH, to].map(p => definitionNotes(vault, 0, top).find(n => n.path === p)!.changes.at(-1)!.at)
    expect(came).toBeLessThan(gone!)
    // from anywhere else it says from where
    writeFileSync(join(vault, from), 'cron')
    await notingWrites(vault, [from, moved], () => moveEntry(vault, from, moved), { top })
    await notingWrites(vault, ['n.md', copied], () => moveEntry(vault, 'n.md', copied), { top })
    expect([notes()[moved], notes()[copied]]).toEqual([[{ text: 'cron', from: [textHash('cron'), 'none'], takenFrom: from }], [{ text: 'n', from: [textHash('n'), 'none'], takenFrom: 'n.md' }]])
    // one that fails moves nothing
    writeFileSync(join(vault, PATH), 'again')
    await expect(notingWrites(vault, [PATH, to], () => moveEntry(vault, PATH, to), { top })).rejects.toThrow()
    expect(notes()[to]).toHaveLength(1)
    // many changes later it still says so
    for (let i = 0; i < 60; i++) await notingWrites(vault, [to], () => writeNote(vault, to, `text ${i}`), { top })
    expect(notes()[to]![0]).toMatchObject({ movedFrom: PATH })
})

test.skipIf(process.platform === 'win32')('a definition saved by the path of the folder that .daemon leads to is noted by its own', async () => {
    const [vault, top] = [makeVault({ 'Brain/crons/c.md': 'one', 'Brain/processes/p.md': 'one', 'Brain/n.md': 'n', 'Other/crons/c.md': 'x' }), tempDir('notes-')]
    symlinkSync('Brain', join(vault, '.daemon'))
    await notingWrites(vault, ['Brain/crons/c.md', 'Brain/n.md', 'Other/crons/c.md'], () => writeNote(vault, 'Brain/crons/c.md', 'two'), { top })
    noteDefinitions(vault, ['Brain/processes/p.md', 'Brain/n.md', 'Other/crons/c.md'], top)
    expect(definitionNotes(vault, 0, top).map(n => [n.path, n.changes.map(c => c.text)]).sort()).toEqual([
        ['.daemon/crons/c.md', ['two']],
        ['.daemon/processes/p.md', ['one']],
    ])
})

test.skipIf(process.platform === 'win32')('a note whose folder is led to the definitions while it is saved is none', async () => {
    const [vault, top] = [makeVault({ 'Reports/today.md': 'one', '.daemon/processes/p.md': 'x' }), tempDir('notes-')]
    const save = async () => {
        renameSync(join(vault, 'Reports'), join(vault, 'Aside'))
        symlinkSync('.daemon/processes', join(vault, 'Reports'))
        await writeNote(vault, 'Reports/today.md', 'two')
    }
    await notingWrites(vault, ['Reports/today.md'], save, { top })
    noteDefinition(vault, 'Reports/today.md', 'two', top)
    noteDefinitions(vault, ['Reports/today.md'], top)
    expect(definitionNotes(vault, 0, top)).toEqual([])
})

test.skipIf(process.platform === 'win32')('a link that follows a move of the person in such a definition is noted, and one that follows an agent\'s is not', async () => {
    const vault = makeVault({ 'Alpha.md': '', 'Brain/crons/c.md': 'read [[Alpha]]' })
    symlinkSync('Brain', join(vault, '.daemon'))
    const move = (from: string, to: string, opts = {}) => moveWithLinks(vault, from, to, async () => moveEntry(vault, from, to), opts)
    await move('Alpha.md', 'Omega.md')
    const texts = () => definitionNotes(vault, 0).flatMap(n => n.changes.map(c => [n.path, c.text, c.from]))
    expect(texts()).toEqual([['.daemon/crons/c.md', 'read [[Omega]]', [textHash('read [[Alpha]]')]]])
    await move('Omega.md', 'Beta.md', { agent: 'daemon' })
    expect(readFileSync(join(vault, 'Brain/crons/c.md'), 'utf8')).toBe('read [[Beta]]')
    expect(texts()).toHaveLength(1)
})
