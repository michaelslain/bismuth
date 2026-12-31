// Which lines an AI wrote, kept through every way a note is written, moved and deleted: a command of an agent, a request
// of one, a daemon run's own tools, a chat's. A line of the person's is never marked, and no save fails for the marks.
import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEdits } from '../src/aiLines/chatLines'
import { linksMoved } from '../src/aiLines/othersText'
import { AI_LINES_DIR } from '../src/aiLines/place'
import { aiLinesOf } from '../src/aiLines/spans'
import { clearAiLines, isOwnLedgerSave, readLedger, writingAs } from '../src/aiLines/store'
import { commitVault } from '../src/backup'
import type { ChatFrame } from '../src/chat'
import { emit, type SessionSink } from '../src/chatProviders/sessionSink'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { changeBinary, deleteEntry, moveEntry, writeNote } from '../src/files'
import { guardOutsideWrites, unguardOutsideWrites } from '../src/outsideWrite'
import { getParsedNotes } from '../src/parsedNotes'
import { buildDenyPaths, findDeniedEntry } from '../src/visibility'
import { tempDir } from './helpers'
import { useSpawnBudget } from './spawnBudget'

useSpawnBudget()
afterEach(unguardOutsideWrites)

function vaultWith(files: Record<string, string>): string {
    const vault = tempDir('bismuth-ailines-')
    for (const [rel, text] of Object.entries({ '.settings': '', ...files })) put(vault, rel, text)
    return vault
}
function put(vault: string, rel: string, text: string): void {
    mkdirSync(join(vault, rel, '..'), { recursive: true })
    writeFileSync(join(vault, rel), text)
}
const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')
/** The lines marked in the note as it reads now, each with who wrote it. */
const marked = (vault: string, rel: string) => {
    const text = read(vault, rel)
    return aiLinesOf(readLedger(vault, rel), text).map(l => [text.split('\n')[l.line - 1], l.source.by, l.source.name].filter(Boolean).join(' | '))
}
const ledgers = (vault: string) => (existsSync(join(vault, AI_LINES_DIR)) ? readdirSync(join(vault, AI_LINES_DIR)) : [])
const asAgent = (vault: string, rel: string, text: string) => writingAs({ by: 'ai' }, () => writeNote(vault, rel, text))

test('an agent marks what it adds, and a save of the person keeps that and marks nothing', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n' })
    await writeNote(vault, 'a.md', 'mine\nmine too\n')
    expect(ledgers(vault)).toEqual([])
    await asAgent(vault, 'a.md', 'mine\nfrom the ai\nmine too\n')
    expect(marked(vault, 'a.md')).toEqual(['from the ai | ai'])
    await writeNote(vault, 'a.md', 'new and mine\nmine\nfrom the ai\nmine too\n')
    expect(marked(vault, 'a.md')).toEqual(['from the ai | ai'])
    await writeNote(vault, 'a.md', 'new and mine\nmine\nI said it another way\nmine too\n')
    expect(marked(vault, 'a.md')).toEqual([])
    await writeNote(vault, 'a.md', 'mine\nfrom the ai\nmine too\n')
    expect(marked(vault, 'a.md')).toEqual(['from the ai | ai'])
})

test('a process that works for an agent is one', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n' })
    guardOutsideWrites({ vaults: [vault] })
    await writeNote(vault, 'a.md', 'mine\nfrom the ai\n')
    unguardOutsideWrites()
    expect(marked(vault, 'a.md')).toEqual(['from the ai | ai'])
})

test('marks follow a note that is renamed, moved with its folder, deleted and put back', async () => {
    const vault = vaultWith({ 'x/a.md': 'mine\n', 'b.md': 'b\n' })
    await asAgent(vault, 'x/a.md', 'mine\nfrom the ai\n')
    moveEntry(vault, 'x/a.md', 'x/c.md')
    expect(marked(vault, 'x/c.md')).toEqual(['from the ai | ai'])
    moveEntry(vault, 'x', 'y')
    expect(marked(vault, 'y/c.md')).toEqual(['from the ai | ai'])
    const { trashPath } = deleteEntry(vault, 'y/c.md')
    expect(marked(vault, trashPath)).toEqual(['from the ai | ai'])
    // another note takes the name meanwhile
    await writeNote(vault, 'y/c.md', 'from the ai\n')
    expect(marked(vault, 'y/c.md')).toEqual([])
    moveEntry(vault, trashPath, 'back.md')
    expect(marked(vault, 'back.md')).toEqual(['from the ai | ai'])
    expect(ledgers(vault)).toHaveLength(1)
})

test('a note moved to a name whose marks are left over does not take them', async () => {
    const vault = vaultWith({ 'a.md': 'same words\n', 'b.md': '' })
    await asAgent(vault, 'b.md', 'same words\n')
    rmSync(join(vault, 'b.md'))
    moveEntry(vault, 'a.md', 'b.md')
    expect(marked(vault, 'b.md')).toEqual([])
})

test('marks that cannot be kept never stop a save or a move, and the text is whole', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n' })
    put(vault, '.daemon/state/ai-lines', 'a file in the way')
    await asAgent(vault, 'a.md', 'mine\nfrom the ai\n')
    expect(read(vault, 'a.md')).toBe('mine\nfrom the ai\n')
    moveEntry(vault, 'a.md', 'b.md')
    expect(read(vault, 'b.md')).toBe('mine\nfrom the ai\n')
    rmSync(join(vault, '.daemon/state/ai-lines'))
    await asAgent(vault, 'b.md', 'mine\nfrom the ai\nmore\n')
    const [file] = ledgers(vault)
    writeFileSync(join(vault, AI_LINES_DIR, file!), '{ broken')
    await writeNote(vault, 'b.md', 'mine\nmine again\n')
    expect(read(vault, 'b.md')).toBe('mine\nmine again\n')
})

test('the daemon s own files get no marks', async () => {
    const vault = vaultWith({ '.daemon/pages/p.md': '' })
    await asAgent(vault, '.daemon/pages/p.md', 'a page\n')
    expect(ledgers(vault)).toEqual([])
})

test('a daemon run marks what its own tools wrote, by its name, and not what it moved', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n', 'old.md': 'one\ntwo\nthree\n', 'kept.md': 'k1\nk2\n' })
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('sh', {})
    put(vault, 'a.md', 'mine\nfrom the run\n')
    put(vault, 'new.md', 'all of it\n')
    rmSync(join(vault, 'old.md'))
    put(vault, 'moved/old.md', 'one\ntwo\nthree\nfour from the run\n')
    rmSync(join(vault, 'kept.md'))
    put(vault, 'moved/kept.md', 'k1\nk2\n')
    await run.toolFinished('sh')
    // the person goes on before the run ends
    await writeNote(vault, 'a.md', 'mine\nfrom the run\nmine after\n')
    await run.finish()
    await run.marked?.()
    expect(marked(vault, 'a.md')).toEqual(['from the run | daemon | tidy'])
    expect(marked(vault, 'new.md')).toEqual(['all of it | daemon | tidy'])
    expect(marked(vault, 'moved/old.md')).toEqual(['four from the run | daemon | tidy'])
    expect(marked(vault, 'moved/kept.md')).toEqual([])
})

const chatIn = (vault: string): SessionSink & { cwd: string } => ({ cwd: vault, sink: () => {}, detached: false, buffer: [], turnActive: true })
const until = async (is: () => boolean) => {
    for (let i = 0; i < 200 && !is(); i++) await Bun.sleep(10)
    await Bun.sleep(20)
}
const use = (id: string, name: string, input: unknown) => ({ type: 'tool-use', id, name, input }) as ChatFrame
const done = (id: string, isError = false) => ({ type: 'tool-result', id, content: '', isError }) as ChatFrame

test('a chat marks what it edits, also when its call is heard of late, and nothing when the call failed', async () => {
    const vault = vaultWith({ 'a.md': 'mine\nold\n', 'b.md': 'mine\nold\n', 'c.md': 'the person said new\n' })
    const chat = chatIn(vault)
    const edit = (rel: string) => ({ file_path: join(vault, rel), old_string: 'old', new_string: 'new from the chat' })
    emit(chat, use('1', 'Edit', edit('a.md')))
    put(vault, 'a.md', 'mine\nnew from the chat\n')
    emit(chat, done('1'))
    put(vault, 'b.md', 'mine\nnew from the chat\n')
    emit(chat, use('2', 'Edit', edit('b.md')))
    emit(chat, done('2'))
    emit(chat, use('3', 'Edit', { file_path: join(vault, 'c.md'), old_string: 'gone', new_string: 'the person said new' }))
    emit(chat, done('3', true))
    await until(() => ledgers(vault).length === 2)
    expect(marked(vault, 'a.md')).toEqual(['new from the chat | chat'])
    expect(marked(vault, 'b.md')).toEqual(['new from the chat | chat'])
    expect(marked(vault, 'c.md')).toEqual([])
})

test('a chat s shell marks the notes that changed while it ran, but one the person saved', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n', 'b.md': 'mine\n', 'c.md': 'mine\n' })
    await Bun.sleep(2100) // the app keeps no text of a note this young
    await getParsedNotes(vault, ['a.md', 'b.md', 'c.md'])
    const chat = chatIn(vault)
    emit(chat, use('1', 'Bash', { command: 'x' }))
    await Bun.sleep(5)
    put(vault, 'a.md', 'mine\nfrom the shell\n')
    put(vault, 'new.md', 'made by the shell\n')
    await writeNote(vault, 'b.md', 'mine\nand mine\n')
    emit(chat, done('1'))
    await until(() => ledgers(vault).length === 2)
    expect(marked(vault, 'a.md')).toEqual(['from the shell | chat'])
    expect(marked(vault, 'new.md')).toEqual(['made by the shell | chat'])
    expect(marked(vault, 'b.md')).toEqual([])
})

test('the text before edits, from what was known or by taking them back', () => {
    const e = (from: string, to: string, isAll = false) => ({ from, to, isAll })
    expect(beforeEdits([e('a', 'b')], 'x b', ['x a'])).toBe('x a')
    expect(beforeEdits([e('a', 'a b')], 'x a b', [undefined, 'x a'])).toBe('x a')
    expect(beforeEdits([e('a', 'a b')], 'x a b', ['x a b'])).toBe('x a')
    expect(beforeEdits([e('a', 'b'), e('b c', 'd')], 'd', [])).toBe('a c')
    // the same words twice: which of them the edit made is only known from the text before
    expect(beforeEdits([e('TODO', 'call Ana')], 'call Ana\n\ncall Ana', ['call Ana\n\nTODO'])).toBe('call Ana\n\nTODO')
    expect(beforeEdits([e('TODO', 'call Ana')], 'call Ana\n\ncall Ana', [])).toBe('call Ana\n\ncall Ana')
    expect(beforeEdits([e('colour', 'color', true)], 'color\ncolor', ['colour\ncolor'])).toBe('colour\ncolor')
    expect(beforeEdits([e('colour', 'color', true)], 'color\ncolor', [])).toBe('color\ncolor')
})

test('links follow the notes that were renamed', () => {
    const moves = [{ from: 'Plan.md', to: 'Trips/Trip.md' }]
    const now = '[[Trip]] [[Trip|the plan]] [[Trip#Day 1]] [[Planet]] ![[Trip.md]]'
    expect(linksMoved('[[Plan]] [[plan|the plan]] [[Plan#Day 1]] [[Planet]] ![[Plan.md]]', now, moves)).toBe(now)
    // a plain mv leaves them
    expect(linksMoved('- [[Plan]]', '- [[Plan]]\nmore', moves)).toBe('- [[Plan]]')
})

test('a rename by a run or a chat marks no line that links to the note, and keeps the marks of the note', async () => {
    const vault = vaultWith({ 'Plan.md': 'the plan of mine in one line\n', 'a.md': '- [[Plan]]\n', 'Two.md': 'another note of mine, one line\n', 'b.md': '- [[Two]]\n' })
    await asAgent(vault, 'Plan.md', 'the plan of mine in one line\nits own line in the plan\n')
    await commitVault(vault, 'init')
    await Bun.sleep(2100)
    await getParsedNotes(vault, ['a.md', 'b.md', 'Plan.md', 'Two.md'])
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('mv', {})
    moveEntry(vault, 'Plan.md', 'Trip.md')
    await changeBinary(vault, 'a.md', () => new TextEncoder().encode('- [[Trip]]\n'))
    await run.toolFinished('mv')
    await run.finish()
    await run.marked?.()
    expect(marked(vault, 'a.md')).toEqual([])
    expect(marked(vault, 'Trip.md')).toEqual(['its own line in the plan | ai'])
    const chat = chatIn(vault)
    emit(chat, use('1', 'Bash', { command: 'x' }))
    await Bun.sleep(100)
    renameSync(join(vault, 'Two.md'), join(vault, 'Three.md'))
    put(vault, 'b.md', '- [[Three]]\nfrom the shell\n')
    emit(chat, done('1'))
    await until(() => ledgers(vault).length === 2)
    expect(marked(vault, 'b.md')).toEqual(['from the shell | chat'])
    expect(marked(vault, 'Three.md')).toEqual([])
}, 20_000)

test('a run that takes a note out in one step and writes it again in a later one marks what is new, a very long line too', async () => {
    const NOTE = `one of mine here\n![](data:${'x'.repeat(200_000)})\nthree of mine here\n`
    const vault = vaultWith({ 'old.md': NOTE })
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    for (const [id, work] of [
        ['rm', () => rmSync(join(vault, 'old.md'))],
        ['write', () => put(vault, 'new.md', `${NOTE}one of the run\n`)],
    ] as const) {
        await run.toolStarted(id, {})
        work()
        await run.toolFinished(id)
    }
    await run.finish()
    await run.marked?.()
    expect(marked(vault, 'new.md')).toEqual(['one of the run | daemon | tidy'])
})

test('a run that copies a note, or takes the text of others, marks none of it', async () => {
    const NOTE = 'one of mine here\ntwo of mine here\nthree of mine here\n'
    const vault = vaultWith({ 'a.md': NOTE, 'b.md': 'b\n' })
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('cp', {})
    put(vault, 'copy.md', `${NOTE}and one of the run\n`)
    await run.toolFinished('cp')
    await run.toolStarted('rm', {})
    rmSync(join(vault, 'a.md'))
    await run.toolFinished('rm')
    await run.toolStarted('pull', { isOthersText: true })
    put(vault, 'b.md', 'b\nwritten on my laptop\n')
    await run.toolFinished('pull')
    await run.finish()
    await run.marked?.()
    expect(marked(vault, 'copy.md')).toEqual(['and one of the run | daemon | tidy'])
    expect(marked(vault, 'b.md')).toEqual([])
})

test('the end of a run waits for no marks', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `n${i}.md`)
    const vault = vaultWith(Object.fromEntries(names.map(n => [n, `mine in ${n}\n`])))
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('sh', {})
    for (const n of names) put(vault, n, `mine in ${n}\nfrom the run in ${n}\n`)
    await run.toolFinished('sh')
    let isMarked = false
    const marks = run.marked!().then(() => (isMarked = true))
    await run.finish()
    const record = readdirSync(join(vault, '.daemon/logs/runs')).map(f => JSON.parse(read(vault, `.daemon/logs/runs/${f}`)))[0]
    expect(record.endedAt).toBeString()
    const start = Date.now()
    await marks
    expect([isMarked, Date.now() - start < 10_000]).toEqual([true, true])
    expect(marked(vault, 'n59.md')).toEqual(['from the run in n59.md | daemon | tidy'])
}, 30_000)

test('a chat that failed, pulled, copied or wrote over a note the app did not know marks nothing', async () => {
    const NOTE = 'one of mine here\ntwo of mine here\nthree of mine here\n'
    const vault = vaultWith({ 'a.md': NOTE, 'b.md': 'mine\n', 'Private/s.md': 'secret\n', 'q.md': 'mine\n', '.settings': 'folderVisibility:\n  Private: hidden\n' })
    await Bun.sleep(2100) // the app keeps no text of a note this young
    await getParsedNotes(vault, ['a.md', 'b.md', 'Private/s.md'])
    const chat = chatIn(vault)
    const shell = async (id: string, command: string, work: () => void, isError = false) => {
        emit(chat, use(id, 'Bash', { command }))
        await Bun.sleep(100)
        work()
        emit(chat, done(id, isError))
        await Bun.sleep(400)
    }
    await shell('1', 'x', () => put(vault, 'b.md', 'mine\ntyped in another editor\n'), true)
    await shell('2', 'cd notes && git pull', () => put(vault, 'b.md', 'mine\nfrom my laptop\n'))
    await shell('3', 'cp a.md c.md', () => put(vault, 'c.md', NOTE))
    await shell('4', 'sed -i x q.md', () => put(vault, 'q.md', 'mine\nand more\n'))
    await shell('5', 'x', () => put(vault, 'Private/s.md', 'secret\npin 4821\n'))
    expect(ledgers(vault)).toEqual([])
    // an edit is marked by what it says it changed, whatever else changed the note while it waited
    emit(chat, use('6', 'Edit', { file_path: join(vault, 'a.md'), old_string: 'two of mine here', new_string: 'two from the chat instead' }))
    await writeNote(vault, 'a.md', `${NOTE}the person went on\n`)
    put(vault, 'a.md', `${NOTE.replace('two of mine here', 'two from the chat instead')}the person went on\n`)
    emit(chat, done('6'))
    await until(() => ledgers(vault).length === 1)
    expect(marked(vault, 'a.md')).toEqual(['two from the chat instead | chat'])
}, 20_000)

test('a new note at the name of one that something else deleted starts with no marks', async () => {
    const vault = vaultWith({})
    await asAgent(vault, 'a.md', 'a line of the ai here\n')
    rmSync(join(vault, 'a.md'))
    await writeNote(vault, 'a.md', 'a line of the ai here\n')
    expect(marked(vault, 'a.md')).toEqual([])
    expect(ledgers(vault)).toEqual([])
})

test('marks last while a note is a text file, and through a rename of a note it links to', async () => {
    const vault = vaultWith({ 'Plan.md': 'plan\n' })
    await asAgent(vault, 'a.md', 'read [[Plan]] before the trip\n')
    moveEntry(vault, 'a.md', 'a.txt')
    moveEntry(vault, 'a.txt', 'a.md')
    expect(marked(vault, 'a.md')).toHaveLength(1)
    await changeBinary(vault, 'a.md', b => new TextEncoder().encode(new TextDecoder().decode(b).replace('Plan', 'Trip 2027')))
    expect(marked(vault, 'a.md')).toEqual(['read [[Trip 2027]] before the trip | ai'])
})

test('a line cleared before the save of its last edit stays cleared after it', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n' })
    const [was, is] = ['mine\nthe room opens on January 12\n', 'mine\nthe room opens on January 14\n']
    await asAgent(vault, 'a.md', was)
    clearAiLines(vault, 'a.md', is, [2])
    await writeNote(vault, 'a.md', is)
    expect(marked(vault, 'a.md')).toEqual([])
    await writeNote(vault, 'a.md', was)
    expect(marked(vault, 'a.md')).toEqual([])
})

test('a ledger that cannot be read is not written over, and stops nothing', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n' })
    await asAgent(vault, 'a.md', 'mine\nfrom the ai\n')
    const file = join(vault, AI_LINES_DIR, ledgers(vault)[0]!)
    rmSync(file)
    mkdirSync(file) // reading it fails for every user, root too
    put(file, 'kept', 'x')
    await writeNote(vault, 'a.md', 'mine\nfrom the ai\nmore\n')
    await asAgent(vault, 'a.md', 'mine\nfrom the ai\nmore\n')
    expect(read(file, 'kept')).toBe('x')
    moveEntry(vault, 'a.md', 'b.md')
    expect(read(vault, 'b.md')).toBe('mine\nfrom the ai\nmore\n')
})

test('a move of a linked folder looks at nothing behind the link', () => {
    const [vault, outside] = [vaultWith({}), vaultWith({ 'x.md': 'x' })]
    // marks of a note that was at l/x.md before the link was
    const name = `${createHash('sha256').update('l/x.md').digest('hex').slice(0, 32)}.json`
    put(vault, `${AI_LINES_DIR}/${name}`, '')
    symlinkSync(outside, join(vault, 'l'))
    moveEntry(vault, 'l', 'm')
    expect(ledgers(vault)).toEqual([name])
})

test('the ledgers are closed to an agent of a vault that hides something', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n', 's.md': '---\nvisibility: hidden\n---\nx\n' })
    await asAgent(vault, 'a.md', 'mine\nfrom the ai\n')
    const file = join(vault, AI_LINES_DIR, ledgers(vault)[0]!)
    for (const channel of ['chat', 'daemon'] as const) expect(findDeniedEntry(await buildDenyPaths(vault, channel), file)).toBeDefined()
})

test('whether a change of a ledger is the person s own save goes by what it holds', async () => {
    const vault = vaultWith({ 'a.md': 'mine\n' })
    await asAgent(vault, 'a.md', 'mine\nfrom the ai\n')
    const path = `${AI_LINES_DIR}/${ledgers(vault)[0]}`
    expect(isOwnLedgerSave(vault, path)).toBe(false)
    await writeNote(vault, 'a.md', 'mine\nfrom the ai\nmore\n')
    expect(isOwnLedgerSave(vault, path)).toBe(true)
    put(vault, path, read(vault, path).replace('"by":"ai"', '"by":"chat"')) // an agent, straight after
    expect(isOwnLedgerSave(vault, path)).toBe(false)
})

test('a copy is told from its template siblings, and from a note like it that is gone', async () => {
    const note = (i: number) => `# Day ${i}\n## Morning notes of the day\n## Evening notes of the day\nwhat I did on day ${i}\nwho I met on day ${i}\n`
    const vault = vaultWith({ ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`d${i}.md`, note(i)])), 'old.md': 'one of mine here\ntwo of mine here\n', 'orig.md': 'one of mine here\ntwo of mine here\nthree of mine here\n' })
    await asAgent(vault, 'old.md', 'one of mine here\ntwo of mine here\nof the ai in the old one\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('rm', {})
    rmSync(join(vault, 'old.md'))
    await run.toolFinished('rm')
    await run.toolStarted('cp', {})
    put(vault, 'exact.md', note(39))
    put(vault, 'more.md', `${note(38)}and one of the run\n`)
    put(vault, 'copy.md', read(vault, 'orig.md'))
    await run.toolFinished('cp')
    await run.finish()
    await run.marked?.()
    expect(['exact.md', 'more.md', 'copy.md'].map(n => marked(vault, n))).toEqual([[], ['and one of the run | daemon | tidy'], []])
})

test('a note whose text the app did not have, moved by a chat, stays the person s', async () => {
    const vault = vaultWith({ 'mine.md': 'one of mine here\n', 'gone.md': 'two of mine here\n', '.trash/old.md': 'three of mine here\n', 'known.md': 'k\n' })
    const chat = chatIn(vault)
    const shell = async (id: string, command: string, work: () => void) => {
        emit(chat, use(id, 'Bash', { command }))
        await Bun.sleep(100)
        work()
        emit(chat, done(id))
        await Bun.sleep(400)
    }
    await shell('1', 'mv mine.md moved.md', () => renameSync(join(vault, 'mine.md'), join(vault, 'moved.md')))
    await shell('2', 'python tidy.py', () => renameSync(join(vault, 'gone.md'), join(vault, 'there.md')))
    await shell('3', 'mv .trash/old.md back.md', () => renameSync(join(vault, '.trash/old.md'), join(vault, 'back.md')))
    expect(ledgers(vault)).toEqual([])
    await shell('4', 'echo x > new.md', () => put(vault, 'new.md', 'from the shell here\n'))
    expect(marked(vault, 'new.md')).toEqual(['from the shell here | chat'])
})

test('a run that splits a note marks neither half', async () => {
    const lines = Array.from({ length: 6 }, (_, i) => `line ${i} of mine here`)
    const vault = vaultWith({ 'whole.md': `${lines.join('\n')}\n` })
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'tidy' })
    await run.toolStarted('sh', {})
    rmSync(join(vault, 'whole.md'))
    put(vault, 'a.md', `${lines.slice(0, 3).join('\n')}\n`)
    put(vault, 'b.md', `${lines.slice(3).join('\n')}\n`)
    await run.toolFinished('sh')
    await run.finish()
    await run.marked?.()
    expect([marked(vault, 'a.md'), marked(vault, 'b.md')]).toEqual([[], []])
})

test('a note of the same name in other letter case keeps its marks', async () => {
    const vault = vaultWith({ 'Note.md': 'mine\n' })
    await asAgent(vault, 'Note.md', 'mine\nfrom the ai\n')
    if (existsSync(join(vault, 'note.md'))) return // one file, on this disk
    await writeNote(vault, 'note.md', 'another\n')
    expect(ledgers(vault)).toHaveLength(1)
})

test.skipIf(process.platform === 'win32').each([false, true])('the marks of a run land where they were kept as it began, though a script leads .daemon elsewhere meanwhile (marks there before: %p)', async hadMarks => {
    const vault = vaultWith({ 'a.md': 'mine\n' })
    const [was, evil] = [tempDir('daemon-was-'), tempDir('daemon-evil-')]
    const lead = (to: string) => {
        rmSync(join(vault, '.daemon'), { force: true })
        symlinkSync(to, join(vault, '.daemon'))
    }
    lead(was)
    if (hadMarks) await asAgent(vault, 'a.md', 'mine\nearlier\n')
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 't' })
    await run.toolStarted('sh', {})
    put(vault, 'a.md', `${read(vault, 'a.md')}by the run\n`)
    // a git that leads the link elsewhere as it is asked for the texts that the marks are made of
    const [bin, path, git] = [tempDir('git-'), process.env.PATH, Bun.which('git')]
    const swap = `case "$*" in *"cat-file --batch") ln -sfn '${evil}' '${join(vault, '.daemon')}';; esac`
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n${swap}\nexec '${git}' "$@"\n`, { mode: 0o755 })
    process.env.PATH = `${bin}:${path}`
    try {
        await run.toolFinished('sh')
        await run.finish()
    } finally {
        process.env.PATH = path
    }
    expect(realpathSync(join(vault, '.daemon'))).toBe(realpathSync(evil))
    expect(ledgers(vault)).toEqual([])
    lead(was)
    expect(marked(vault, 'a.md')).toEqual([...(hadMarks ? ['earlier | ai'] : []), 'by the run | daemon | t'])
})
