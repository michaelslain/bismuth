// `bismuth calendar plan` end to end: what it prints, that a write keeps every event of the person's, and what an agent
// that may not see a note or a calendar gets.
import { describe, expect } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addDaysISO, todayISO } from '../../core/src/dates'
import { PLAN_STATE_FILE } from '../../core/src/planStateFile'
import { makeVault } from '../../core/test/helpers'
import { isolateCliEnv, runCli, test } from './cliHarness'
import { makeLeakVault, runCli as runAs, TOKENS } from './visibilityLeak'

isolateCliEnv()

const D1 = addDaysISO(todayISO(), 1)
const D2 = addDaysISO(todayISO(), 2)
const ALL = ['--weekdays', 'mon-sun']
const CAL = 'cal.base.jsonl'
const HEAD = '{"type":"base","view":"calendar","title":"Mine","x-own":[1, 2]}'
const LUNCH = `{"title":"Lunch","id":"l1","date":"${D1}","startTime":"12:00","endTime":"13:00","color":"red",  "note": "odd  spacing"}`
const vaultOf = (files: Record<string, string> = {}) =>
    makeVault({
        '.settings': '',
        'todo.md': `- [ ] Essay [due ${D2}]\n- [ ] Call [due ${D1}]\n`,
        [CAL]: `${HEAD}\n${LUNCH}\n`,
        ...files,
    })
const plan = (vault: string, ...args: string[]) => runCli(vault, 'calendar', 'plan', ...ALL, ...args)
const key = (view: { tasks: { task: string; text: string }[] }, text: string) => view.tasks.find(t => t.text === text)!.task
const set = (...entries: object[]) => ['--set', JSON.stringify(entries)]

test('read, plan, read again, move, and the file keeps every line of the person', async () => {
    const vault = vaultOf()
    const view = (await plan(vault)).json
    expect(view.calendar).toBe(CAL)
    expect(view.free.find((f: { date: string }) => f.date === D1).slots).toEqual([{ start: '09:00', end: '12:00' }, { start: '13:00', end: '18:00' }])
    const essay = { task: key(view, 'Essay'), date: D1, start: '09:00', end: '11:00' }
    const first = await plan(vault, ...set(essay))
    expect(first.json).toMatchObject({ ok: true, added: [{ title: 'Essay', date: D1, start: '09:00', end: '11:00' }], kept: 0 })
    const lines = readFileSync(join(vault, CAL), 'utf-8').split('\n')
    expect(JSON.parse(lines[0]!)).toMatchObject({ title: 'Mine', 'x-own': [1, 2], categories: [{ name: 'planned' }] })
    expect(lines[1]).toBe(LUNCH)
    expect(JSON.parse(lines[2]!)).toMatchObject({ title: 'Essay', plannedFor: essay.task, category: 'planned', description: expect.stringContaining('[[todo]]') })
    // the same plan again writes nothing
    const before = readFileSync(join(vault, CAL), 'utf-8')
    expect((await plan(vault, ...set(essay))).json).toMatchObject({ added: [], moved: [], removed: [], kept: 1 })
    expect(readFileSync(join(vault, CAL), 'utf-8')).toBe(before)
    expect((await plan(vault, ...set({ ...essay, start: '14:00', end: '15:00' }))).json.moved).toHaveLength(1)
    expect((await plan(vault)).json.blocks).toMatchObject([{ start: '14:00', movable: true }])
    expect((await plan(vault, ...set())).json.removed).toHaveLength(1)
    expect(readFileSync(join(vault, CAL), 'utf-8').split('\n').slice(1).join('\n').trim()).toBe(LUNCH)
}, 60_000)

test('a task kept as a row of a base is planned like one in a note', async () => {
    const row = (o: object) => JSON.stringify(o)
    const jobs = ['{"type":"base","view":"kanban","mode":"tasks","groupBy":"status"}', row({ description: 'Invoice', due: D2, priority: 'high', client: 'Lee' }), row({ description: 'Sent', due: D2, status: 'done' })]
    const vault = vaultOf({
        'work/Jobs.base.jsonl': `${jobs.join('\n')}\n`,
        'Home.md': `---\ntype: base\nview: list\nmode: tasks\n---\n\n- description: Paint\n  due: ${D1}\n  start: ${D1}\n`,
        // draws the notes' tasks, so none of them is listed twice
        'All.base.jsonl': '{"type":"base","view":"list","mode":"tasks","source":"tasks"}\n',
    })
    const view = (await plan(vault)).json
    expect(view.tasks.map((t: { text: string }) => t.text).sort()).toEqual(['Call', 'Essay', 'Invoice', 'Paint'])
    expect(view.tasks.find((t: { text: string }) => t.text === 'Invoice')).toMatchObject({ note: 'work/Jobs.base.jsonl', link: '[[work/Jobs]]', due: D2, priority: 'high' })
    expect(view.tasks.find((t: { text: string }) => t.text === 'Paint')).toMatchObject({ note: 'Home.md', start: D1 })
    const invoice = { task: key(view, 'Invoice'), date: D1, start: '09:00', end: '10:00' }
    expect((await plan(vault, ...set(invoice))).json.added).toHaveLength(1)
    expect(readFileSync(join(vault, CAL), 'utf-8')).toContain(`Planned from [[work/Jobs]], due ${D2}.`)
    // done in the base: its block may go
    writeFileSync(join(vault, 'work/Jobs.base.jsonl'), `${jobs[0]}\n${row({ description: 'Invoice', due: D2, status: 'done' })}\n`)
    const after = (await plan(vault)).json
    expect(after.blocks).toMatchObject([{ title: 'Invoice', task: null, movable: true }])
}, 60_000)

test('a task in a base hidden from an ai is not named to it', async () => {
    const { vault } = makeLeakVault()
    writeFileSync(join(vault, 'Plans.base.jsonl'), '{"type":"base","view":"calendar"}\n')
    writeFileSync(join(vault, 'Jobs.base.jsonl'), `{"type":"base","view":"table","mode":"tasks","visibility":"chat-only"}\n${JSON.stringify({ description: 'Zebrafish', due: D2 })}\n`)
    const view = (await plan(vault, 'Plans.base.jsonl')).json
    expect((await plan(vault, 'Plans.base.jsonl', ...set({ task: key(view, 'Zebrafish'), date: D1, start: '09:00', end: '10:00' }))).code).toBe(0)
    const seen = await runAs(['calendar', 'plan', 'Plans.base.jsonl', ...ALL], { channel: 'daemon', via: 'cli' })
    expect(JSON.parse(seen.stdout).blocks).toMatchObject([{ title: 'private task', task: null, movable: false }])
    expect(seen.stdout + readFileSync(join(vault, 'Plans.base.jsonl'), 'utf-8')).not.toMatch(/Zebrafish|Jobs/)
}, 60_000)

test('anything wrong: one line, a non-zero exit and nothing written', async () => {
    const vault = vaultOf({ 'two.base.jsonl': `${HEAD}\n{"id":"g","title":"Gym","date":"${D1}","startTime":"17:00","endTime":"18:00"}\n` })
    const before = readFileSync(join(vault, CAL), 'utf-8')
    const essay = { task: key((await plan(vault, CAL)).json, 'Essay'), date: D1, start: '09:00', end: '10:00' }
    const cases: [string[], string][] = [
        [[CAL, ...set(essay, { ...essay, start: '12:30', end: '13:30' })], 'covers "Lunch"'],
        [[CAL, ...set({ ...essay, start: '17:30', end: '18:00' })], 'covers "Gym"'],
        [[CAL, '--set', '[{'], 'not valid JSON'],
        [[CAL, '--set', '{}'], 'JSON list'],
        [[CAL, '--set'], '--set'],
        [[CAL, '--hour', '08:00-09:00'], '--hour is not a flag'],
        [[CAL, '--hours', '18-9'], '--hours is'],
        [[CAL, '--days', '400'], '--days'],
        [[CAL, '--gap', '-5'], '--gap'],
        [[CAL, '--gap'], '--gap needs a value'],
        [[CAL, '--gap', '15', ...set({ ...essay, start: '11:00', end: '12:00' })], 'less than 15 minutes from "Lunch"'],
        [['nope.base.jsonl'], 'nope.base.jsonl'],
        [['todo.md'], 'todo.md'],
    ]
    const results = await Promise.all(cases.map(([args]) => plan(vault, ...args)))
    results.forEach((r, i) => {
        expect(r.code, cases[i]![1]).not.toBe(0)
        expect(r.err).toContain(cases[i]![1])
        expect(r.err.trim().split('\n')).toHaveLength(1)
    })
    expect(readFileSync(join(vault, CAL), 'utf-8')).toBe(before)
    expect(existsSync(join(vault, PLAN_STATE_FILE))).toBe(false)
}, 60_000)

describe('lost data', () => {
    test('a base that does not read in full keeps the blocks of its tasks', async () => {
        const head = '{"type":"base","view":"table","mode":"tasks"}'
        const row = (d: string) => JSON.stringify({ description: d, due: D2 })
        const md = (title: string, second: string) => `---\ntype: base\nview: list\nmode: tasks\ntitle: ${title}\n---\n\n- description: Paint\n  due: ${D2}\n- description: ${second}\n  due: ${D2}\n`
        const cases: [string, string, string, number][] = [
            ['T.base.jsonl', `${head}\n${row('Paint')}\n${row('Glue')}\n`, `${head}\n${row('Paint')}\n${row('Glue').slice(0, 12)}`, 1],
            ['T.base.jsonl', `${head}\n${row('Paint')}\n${row('Glue')}\n`, '', 2],
            ['T.md', md('t', 'Glue'), md('t', 'Glue: part 2'), 2],
            ['T.md', md('t', 'Glue'), md('a: b', 'Glue'), 2],
            ['T.md', md('t', 'Glue'), md('t', 'Glue').replace('\n---\n', '\n--\n'), 2],
            ['T.md', md('t', 'Glue'), md('t', 'Glue').slice(4), 2],
            ['T.md', md('t', 'Glue'), md('t', 'Glue').replace('---\n', '--- \ntags:\n- home\n'), 2],
        ]
        await Promise.all(
            cases.map(async ([file, whole, cut, kept]) => {
                const vault = vaultOf({ [file]: whole })
                const view = (await plan(vault)).json
                const both = ['Paint', 'Glue'].map((t, i) => ({ task: key(view, t), date: D1, start: `1${i + 4}:00`, end: `1${i + 5}:00` }))
                expect((await plan(vault, ...set(...both))).json.added).toHaveLength(2)
                writeFileSync(join(vault, file), cut)
                const now = (await plan(vault)).json
                expect(now.notRead).toMatchObject([{ base: file }])
                expect(now.blocks.filter((b: { movable: boolean }) => !b.movable)).toHaveLength(kept)
                await plan(vault, ...set())
                writeFileSync(join(vault, file), whole)
                expect((await plan(vault)).json.blocks).toMatchObject(Array(kept).fill({ movable: true }))
            }),
        )
    }, 60_000)

    test('a block whose row was cut stays, also when a note has a task with the same words', async () => {
        const vault = vaultOf({ 'T.base.jsonl': `{"type":"base","view":"table","mode":"tasks"}\n{"description":"Paint","due":"${D2}"}\n`, 'p.md': `- [ ] Paint [due ${D2}]\n` })
        const twins = (await plan(vault)).json.tasks.filter((t: { text: string }) => t.text === 'Paint')
        const entries = twins.map((t: { task: string }, i: number) => ({ task: t.task, date: D1, start: `1${i + 4}:00`, end: `1${i + 5}:00` }))
        expect((await plan(vault, ...set(...entries))).json.added).toHaveLength(2)
        writeFileSync(join(vault, 'T.base.jsonl'), `{"type":"base","view":"table","mode":"tasks"}\n{"descr`)
        expect((await plan(vault, ...set())).json.removed).toHaveLength(1)
        // its time counts for no other task
        expect((await plan(vault)).json.blocks).toMatchObject([{ task: null, movable: false }])
    }, 30_000)

    test('a note that shows a tasks base is not taken for a broken one', async () => {
        const vault = vaultOf({ 'n.md': `--\n\n- [ ] Paint [due ${D2}]\n\n\`\`\`query\nmode: tasks\n\`\`\`\n` })
        expect((await plan(vault)).json.notRead).toBeUndefined()
    })

    test('a calendar with a broken line is not written, nor planned around', async () => {
        const vault = vaultOf()
        const view = (await plan(vault)).json
        const text = `${HEAD}\n${LUNCH}\n{"id":"half","title":"Cut o\n`
        writeFileSync(join(vault, CAL), text)
        const other = 'other.base.jsonl'
        writeFileSync(join(vault, other), `${HEAD}\n`)
        for (const target of [CAL, other]) {
            const r = await plan(vault, target, ...set({ task: key(view, 'Essay'), date: D1, start: '09:00', end: '10:00' }))
            expect(r.code).not.toBe(0)
        }
        expect(readFileSync(join(vault, CAL), 'utf-8')).toBe(text)
        expect(readFileSync(join(vault, other), 'utf-8')).toBe(`${HEAD}\n`)
    })

    test('a calendar whose settings do not parse refuses every plan, and an old or loose one still takes its time', async () => {
        const vault = vaultOf({ 'other.base.jsonl': `${HEAD}\n` })
        const essay = { task: key((await plan(vault, CAL)).json, 'Essay'), date: D1, start: '09:00', end: '10:00' }
        const row = `- id: a\n  when: ${D1}\n  from: "9:00"\n  title: Exam\n`
        const cases: [string, string, string][] = [
            ['cut.base.jsonl', `{"type":"base","view":"cal\n${LUNCH}\n`, 'cannot be read'],
            ['Bad.md', `---\ntype: base\nview: calendar\ntitle: a: b\n---\n\n- id: a\n  date: ${D1}\n`, 'cannot be read'],
            ['Cut.md', `---\ntype: base\nview: calendar\n--\n\n- id: a\n  date: ${D1}\n`, 'Cut.md cannot be read'],
            ['Top.md', `--\ntype: base\nview: calendar\n---\n\n- id: a\n  date: ${D1}\n`, 'Top.md cannot be read'],
            ['Old.md', `---\ntype: base\nviews:\n  - type: calendar\n    dateField: when\n    startTimeField: from\n---\n\n${row}`, 'covers "Exam"'],
        ]
        for (const [file, text, why] of cases) {
            writeFileSync(join(vault, file), text)
            const r = await plan(vault, 'other.base.jsonl', ...set(essay))
            expect(r.code, file).not.toBe(0)
            expect(r.err).toContain(why)
            rmSync(join(vault, file))
        }
        writeFileSync(join(vault, 'Old.md'), cases.at(-1)![1])
        expect((await plan(vault, 'Old.md', ...set(essay))).err).toContain('columns of its own')
        expect(readFileSync(join(vault, 'other.base.jsonl'), 'utf-8')).toBe(`${HEAD}\n`)
    }, 60_000)

    test('events added at the same time are all kept', async () => {
        const vault = vaultOf()
        const view = (await plan(vault)).json
        const add = (i: number) => runCli(vault, 'calendar', 'add', CAL, '--title', `E${i}`, '--date', D2, '--start', `1${i}:00`, '--end', `1${i}:30`)
        const all = await Promise.all([
            add(0),
            plan(vault, ...set({ task: key(view, 'Essay'), date: D1, start: '09:00', end: '10:00' })),
            add(1),
            add(2),
        ])
        expect(all.map(r => r.code)).toEqual([0, 0, 0, 0])
        const titles = (await runCli(vault, 'calendar', 'list', CAL)).json.map((e: { title: string }) => e.title)
        expect(titles.sort()).toEqual(['E0', 'E1', 'E2', 'Essay', 'Lunch'])
    })

    test('a markdown calendar keeps its frontmatter comment and its events', async () => {
        const md = `---\ntype: base\nview: calendar # mine\n---\n\n- id: a\n  title: Gym\n  date: ${D1}\n  startTime: "17:00"\n  endTime: "18:00"\n  coach: Lee\n`
        const vault = vaultOf({ [CAL]: '', 'Cal.md': md })
        const view = (await plan(vault, 'Cal.md')).json
        expect((await plan(vault, 'Cal.md', ...set({ task: key(view, 'Essay'), date: D1, start: '09:00', end: '10:00' }))).code).toBe(0)
        const text = readFileSync(join(vault, 'Cal.md'), 'utf-8')
        expect(text).toContain('view: calendar # mine')
        expect(text).toContain('coach: Lee')
        expect((await plan(vault, 'Cal.md')).json.blocks).toMatchObject([{ title: 'Essay', movable: true }])
    })
})

test('a deleted block is not planned again until it is asked for', async () => {
    const vault = vaultOf()
    const essay = { task: key((await plan(vault)).json, 'Essay'), date: D1, start: '09:00', end: '10:00' }
    await plan(vault, ...set(essay))
    const id = (await plan(vault)).json.blocks[0].id
    await runCli(vault, 'calendar', 'delete', CAL, id)
    expect((await plan(vault)).json.takenOff).toMatchObject([{ text: 'Essay' }])
    expect((await plan(vault, ...set(essay))).code).not.toBe(0)
    expect((await plan(vault, '--again')).json.takenOff).toEqual([])
    expect((await plan(vault, ...set(essay))).code).toBe(0)
}, 60_000)

describe('hidden notes', () => {
    for (const opts of [{ channel: 'chat' }, { channel: 'daemon', via: 'cli' }, { channel: 'daemon', via: 'mcp' }] as const)
        test(`${opts.channel} ${'via' in opts ? opts.via : ''}: a hidden task and a hidden calendar are not named, and a plan can still be written`, async () => {
            const { vault } = makeLeakVault()
            for (const f of ['open.md', 'Private/secret.md', 'Vault Hidden/inner.md']) {
                const abs = join(vault, f)
                writeFileSync(abs, readFileSync(abs, 'utf-8').replace(/(- \[ \] .*)/, `$1 [due ${D2}]`))
            }
            const secret = join(vault, 'Private/Cal Secret.md')
            writeFileSync(secret, `---\nvisibility: hidden\ntype: base\nview: calendar\n---\n\n- id: s\n  title: ${TOKENS.secret}\n  date: ${D1}\n  startTime: "09:00"\n  endTime: "10:00"\n`)
            const read = await runAs(['calendar', 'plan', ...ALL], opts)
            expect(read.code, read.stderr).toBe(0)
            expect(read.stdout).toContain(TOKENS.open)
            for (const t of [TOKENS.secret, TOKENS.folder, 'Private', 'Secret']) expect(read.stdout).not.toContain(t)
            const entry = { task: JSON.parse(read.stdout).tasks[0].task, date: D1, start: '09:30', end: '10:30' }
            const wrote = await runAs(['calendar', 'plan', ...ALL, ...set(entry)], opts)
            expect(wrote.code, wrote.stderr).toBe(0)
            expect(wrote.stdout + wrote.stderr).not.toContain(TOKENS.secret)
            const named = await runAs(['calendar', 'plan', 'Private/Cal Secret.md', ...ALL], opts)
            expect(named.code).not.toBe(0)
            expect(named.stdout + named.stderr).not.toContain(TOKENS.secret)
            expect(readFileSync(join(vault, PLAN_STATE_FILE), 'utf-8')).not.toContain('Cal')
        })
})

test('a chat-only task that a chat plans is not named to the daemon', async () => {
    const { vault } = makeLeakVault()
    writeFileSync(join(vault, 'Plans.base.jsonl'), '{"type":"base","view":"calendar"}\n')
    writeFileSync(join(vault, 'mine.md'), `---\nvisibility: chat-only\n---\n\n- [ ] Zebrafish [due ${D2}]\n`)
    const chat = await runAs(['calendar', 'plan', 'Plans.base.jsonl', ...ALL], { channel: 'chat' })
    const task = JSON.parse(chat.stdout).tasks.find((t: { text: string }) => t.text === 'Zebrafish').task
    const wrote = await runAs(['calendar', 'plan', 'Plans.base.jsonl', ...ALL, ...set({ task, date: D1, start: '09:00', end: '10:00' })], { channel: 'chat' })
    expect(wrote.code, wrote.stderr).toBe(0)
    const seen = await runAs(['calendar', 'plan', 'Plans.base.jsonl', ...ALL], { channel: 'daemon', via: 'cli' })
    expect(JSON.parse(seen.stdout).blocks).toMatchObject([{ title: 'private task', task: null, movable: false }])
    expect(seen.stdout + readFileSync(join(vault, 'Plans.base.jsonl'), 'utf-8')).not.toMatch(/Zebrafish|mine/)
}, 60_000)

test('a hidden task that the owner plans into a chat-only calendar is not named to a chat', async () => {
    const { vault } = makeLeakVault()
    writeFileSync(join(vault, 'Plans.base.jsonl'), '{"type":"base","view":"calendar","visibility":"chat-only"}\n')
    writeFileSync(join(vault, 'mine.md'), `---\nvisibility: hidden\n---\n\n- [ ] Zebrafish [due ${D2}]\n`)
    const view = (await plan(vault, 'Plans.base.jsonl')).json
    expect((await plan(vault, 'Plans.base.jsonl', ...set({ task: key(view, 'Zebrafish'), date: D1, start: '09:00', end: '10:00' }))).code).toBe(0)
    const chat = await runAs(['calendar', 'plan', 'Plans.base.jsonl', ...ALL], { channel: 'chat' })
    expect(JSON.parse(chat.stdout).blocks).toMatchObject([{ title: 'private task', task: null, movable: false }])
    expect(chat.stdout).not.toMatch(/Zebrafish|mine/)
}, 60_000)

test('--again beside a plan that is written forgets none of its blocks', async () => {
    const vault = vaultOf(Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`n/${i}.md`, `note ${i}\n`])))
    const essay = { task: key((await plan(vault)).json, 'Essay'), date: D1, start: '09:00', end: '10:00' }
    await Promise.all([plan(vault, '--again'), plan(vault, ...set(essay)), plan(vault, '--again'), plan(vault, '--again')])
    expect((await plan(vault)).json.blocks).toMatchObject([{ title: 'Essay', movable: true }])
}, 60_000)

test('moving a file that a planned task links to, and the note of two tasks alike, keeps every block', async () => {
    const vault = vaultOf({ 'todo.md': `- [ ] read [[lib/src]] [due ${D2}]\n${`- [ ] Paint [due ${D2}]\n`.repeat(2)}`, 'lib/src.md': 's' })
    const tasks = (await plan(vault)).json.tasks as { task: string }[]
    const entries = (list: { task: string }[]) => list.map((t, i) => ({ task: t.task, date: D1, start: `1${i + 3}:00`, end: `1${i + 4}:00` }))
    expect((await plan(vault, ...set(...entries(tasks)))).json.added).toHaveLength(3)
    expect((await runCli(vault, 'move', 'lib/src.md', 'books/src.md')).code).toBe(0)
    expect((await runCli(vault, 'move', 'todo.md', 'home/todo.md')).code).toBe(0)
    const now = (await plan(vault)).json
    expect(now.blocks.map((b: { movable: boolean; problem?: string }) => [b.movable, b.problem])).toEqual(Array(3).fill([true, undefined]))
    expect((await plan(vault, ...set(...entries(now.tasks)))).json).toMatchObject({ added: [], moved: [], removed: [], kept: 3 })
}, 60_000)
