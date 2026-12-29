// Planned blocks follow a move that Bismuth makes (core/src/planMove.ts), through the move itself.
import { afterAll, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseCalendarFile, serializeCalendarFile } from '../src/calendar'
import { commitVault } from '../src/backup'
import { applyPlan, planTasks, planView, readPlanState, type PlanInput, type PlanState } from '../src/calendarPlan'
import { storedTasks } from '../src/bases/storedTasks'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { redoRun, undoRun } from '../src/daemonRuns/undo'
import { getFileAccess } from '../src/fileAccess'
import { listBases, listMarkdown, moveEntry } from '../src/files'
import { finishOwed, moveWithLinks, type MoveLinksOpts } from '../src/linkFix/moveLinks'
import { PLAN_STATE_FILE } from '../src/planStateFile'
import { extractTasks } from '../src/taskParse'
import { makeVault } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

const CAL = 'cal.base.jsonl'
const DUE = '2030-01-10'
const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8')
const stateOf = (vault: string): PlanState => readPlanState(read(vault, PLAN_STATE_FILE))
const move = (vault: string, from: string, to: string, opts?: MoveLinksOpts) => moveWithLinks(vault, from, to, async () => moveEntry(vault, from, to), opts)

/** What a plan reads of the vault, on a Monday before the due date. */
async function look(vault: string): Promise<PlanInput> {
    const paths = [...(await listMarkdown(vault)), ...(await listBases(vault))].sort()
    const tasks = planTasks(paths.flatMap(p => [...(p.endsWith('.md') ? extractTasks(read(vault, p), p) : []), ...storedTasks(read(vault, p), p)]))
    return {
        window: { today: '2030-01-07', minute: 0, days: 7, hours: [{ start: '09:00', end: '18:00' }], weekdays: [1, 2, 3, 4, 5] },
        tasks,
        calendar: CAL,
        events: parseCalendarFile(read(vault, CAL)).events,
        others: [],
        otherCalendars: [],
        notes: { seen: paths, someHidden: false },
        state: existsSync(join(vault, PLAN_STATE_FILE)) ? stateOf(vault) : { v: 1, blocks: {} },
    }
}

/** A vault with a block for each of its tasks, one hour each from nine on. */
async function plannedVault(files: Record<string, string>) {
    const vault = makeVault({ [CAL]: '{"type":"base","view":"calendar"}\n', ...files })
    const input = await look(vault)
    const entries = input.tasks.map((t, i) => ({ task: t.task, date: '2030-01-08', start: `${i + 10}:00`, end: `${i + 11}:00` }))
    const r = applyPlan(input, { type: 'base', view: 'calendar' }, entries)
    writeFileSync(join(vault, CAL), serializeCalendarFile(r.frontmatter, r.events, 'jsonl', read(vault, CAL)))
    mkdirSync(join(vault, '.daemon'), { recursive: true })
    writeFileSync(join(vault, PLAN_STATE_FILE), JSON.stringify(r.after))
    return { vault, titles: r.added.map(e => e.title) }
}

function writePlan(vault: string, r: ReturnType<typeof applyPlan>): void {
    writeFileSync(join(vault, CAL), serializeCalendarFile(r.frontmatter, r.events, 'jsonl', read(vault, CAL)))
    writeFileSync(join(vault, PLAN_STATE_FILE), JSON.stringify(r.after))
}

/** The task and state of each block, which must all have one and be free to move. */
async function follows(vault: string, count: number) {
    const input = await look(vault)
    const { blocks } = planView(input)
    expect(blocks.map(b => b.movable)).toEqual(Array(count).fill(true))
    expect(blocks.some(b => b.problem)).toBe(false)
    expect(new Set(blocks.map(b => b.task)).size).toBe(count)
    expect(blocks.map(b => b.task)).toEqual(input.tasks.map(t => t.task))
    return input
}

test('a file that planned tasks link to is moved or renamed, and moved back', async () => {
    const files = {
        'src.md': 's',
        'other/src.md': 'o',
        'todo.md': `- [ ] read [the source](src.md) [due ${DUE}]\n- [ ] sum up [[other/src]] [due ${DUE}]\n- [ ] read [it](other/src.md) [due ${DUE}]\n`,
    }
    const { vault } = await plannedVault(files)
    const was = read(vault, PLAN_STATE_FILE)
    await move(vault, 'src.md', 'work/src.md')
    expect(read(vault, 'todo.md')).toContain('(work/src.md)')
    await follows(vault, 3)
    await move(vault, 'other', 'third')
    expect(read(vault, 'todo.md')).toContain('[[third/src]]')
    await follows(vault, 3)
    await move(vault, 'third/src.md', 'third/book.md')
    expect(read(vault, 'todo.md')).toContain('[[third/book]]')
    await follows(vault, 3)
    await move(vault, 'third/book.md', 'third/src.md')
    await move(vault, 'third', 'other')
    await move(vault, 'work/src.md', 'src.md')
    expect(read(vault, 'todo.md')).toBe(files['todo.md'])
    await follows(vault, 3)
    expect(JSON.parse(read(vault, PLAN_STATE_FILE))).toEqual(JSON.parse(was))
})

test('a note moves with the file it links to, and two of its lines are the same', async () => {
    const same = `- [ ] read [[work/src]] [due ${DUE}]\n`
    const { vault } = await plannedVault({ 'work/src.md': 's', 'work/todo.md': same + same })
    await move(vault, 'work', 'home')
    expect(read(vault, 'home/todo.md')).toBe(same.replace('work', 'home').repeat(2))
    await follows(vault, 2)
    // renamed: the description of the block names the note
    await move(vault, 'home/todo.md', 'home/tasks.md')
    expect(read(vault, CAL)).toContain('[[home/tasks]]')
    await follows(vault, 2)
})

test('a tasks base is moved and then loses a row', async () => {
    const row = (d: string) => `${JSON.stringify({ description: d, due: DUE })}\n`
    const { vault } = await plannedVault({ 'T.base.jsonl': `{"type":"base","view":"table","mode":"tasks"}\n${row('Paint')}${row('Glue')}` })
    await move(vault, 'T.base.jsonl', 'x/T.base.jsonl')
    await follows(vault, 2)
    writeFileSync(join(vault, 'x/T.base.jsonl'), read(vault, 'x/T.base.jsonl').replace(row('Glue'), '{"descr'))
    const input = await look(vault)
    const cut = { ...input, notes: { ...input.notes, unread: ['x/T.base.jsonl'] } }
    expect(planView(cut).blocks.map(b => b.movable).sort()).toEqual([false, true])
    expect(applyPlan(cut, {}, []).removed).toHaveLength(1)
})

test('a block that the person changed, and the task of one, stay theirs', async () => {
    const { vault } = await plannedVault({ 'src.md': 's', 'todo.md': `- [ ] read [[src]] [due ${DUE}]\n` })
    writeFileSync(join(vault, CAL), read(vault, CAL).replace('"10:00"', '"13:00"').replace('"11:00"', '"14:00"'))
    await move(vault, 'src.md', 'book.md')
    const input = await look(vault)
    expect(planView(input).blocks).toMatchObject([{ task: input.tasks[0]!.task, movable: false }])
})

test('a vault with nothing planned gets no file, and a move that touches no planned task writes none', async () => {
    const plain = makeVault({ 'a.md': '[[b]]', 'b.md': 'b' })
    await move(plain, 'b.md', 'c.md')
    expect(existsSync(join(plain, PLAN_STATE_FILE))).toBe(false)
    const { vault } = await plannedVault({ 'todo.md': `- [ ] Essay [due ${DUE}]\n`, 'a.md': '[[b]]', 'b.md': 'b' })
    const at = statSync(join(vault, PLAN_STATE_FILE)).ino
    await move(vault, 'b.md', 'c.md')
    expect(statSync(join(vault, PLAN_STATE_FILE)).ino).toBe(at)
})

test('a state that cannot be written stops no move', async () => {
    const { vault } = await plannedVault({ 'src.md': 's', 'todo.md': `- [ ] read [[src]] [due ${DUE}]\n` })
    const was = read(vault, PLAN_STATE_FILE)
    const log = spyOn(console, 'error').mockImplementation(() => {})
    const write = spyOn(await getFileAccess(), 'writeNote').mockRejectedValue(new Error('disk full'))
    try {
        expect((await move(vault, 'src.md', 'book.md')).links).toEqual({ notes: [CAL, 'todo.md'], left: [] })
        expect(log).toHaveBeenCalled()
    } finally {
        write.mockRestore()
        log.mockRestore()
    }
    expect(read(vault, PLAN_STATE_FILE)).toBe(was)
})

test('a note hidden from the agent that moved a file follows once the app finishes the move', async () => {
    const { vault } = await plannedVault({ 'src.md': 's', 'todo.md': `---\nvisibility: hidden\n---\n\n- [ ] read [[src]] [due ${DUE}]\n` })
    const was = stateOf(vault)
    await move(vault, 'src.md', 'book.md', { agent: 'chat', skip: p => p === 'todo.md' })
    expect(read(vault, 'todo.md')).toContain('[[src]]')
    expect(Object.values(stateOf(vault).blocks)[0]!.task).toBe(Object.values(was.blocks)[0]!.task)
    await finishOwed(vault, undefined, true)
    expect(read(vault, 'todo.md')).toContain('[[book]]')
    const input = await look(vault)
    expect(planView(input).blocks[0]!.task).toBe(input.tasks[0]!.task)
})

test('the calendar is moved, and then a note, with no plan in between', async () => {
    const { vault } = await plannedVault({ 'todo.md': `- [ ] Essay [due ${DUE}]\n` })
    await move(vault, CAL, 'x/cal.base.jsonl')
    await move(vault, 'todo.md', 'tasks.md')
    await move(vault, 'x/cal.base.jsonl', CAL)
    await follows(vault, 1)
})

test('a markdown calendar with a byte order mark follows a rename', async () => {
    const { vault } = await plannedVault({ 'todo.md': `- [ ] Essay [due ${DUE}]\n` })
    const { frontmatter, events } = parseCalendarFile(read(vault, CAL))
    const md = serializeCalendarFile(frontmatter, events, 'md')
    await move(vault, CAL, 'cal.md')
    writeFileSync(join(vault, 'cal.md'), `\uFEFF${md}`)
    await move(vault, 'todo.md', 'tasks.md')
    const text = read(vault, 'cal.md').replace('\uFEFF', '')
    expect(text).toContain('[[tasks]]')
    writeFileSync(join(vault, CAL), text)
    await follows(vault, 1)
})

/** Runs `work` as a daemon run, in a vault with a plan. */
async function runOf(vault: string, work: () => Promise<unknown>) {
    await commitVault(vault, 'init')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'test' })
    await run!.toolStarted('t', {})
    await work()
    await run!.toolFinished('t')
    await run!.finish()
    return run!.id
}

const essay = `- [ ] Essay [due ${DUE}]\n`
const RUNS: [string, Record<string, string>, string, string][] = [
    ['a note renamed', { 'todo.md': essay }, 'todo.md', 'tasks.md'],
    ['a note moved, beside one with the same words', { 'other.md': essay, 'todo.md': essay }, 'todo.md', 'work/todo.md'],
    ['a linked file renamed', { 'src.md': 's', 'todo.md': `- [ ] read [[src]] [due ${DUE}]\n` }, 'src.md', 'book.md'],
    ['a linked PDF with brackets in its name, in a long task', { 'Study(2020).pdf': 'p', 'todo.md': `- [ ] read [it](Study(2020).pdf) ${'word '.repeat(60)} [due ${DUE}]\n` }, 'Study(2020).pdf', 'read/Study(2021) of it.pdf'],
    ['a linked base renamed', { 'Books.base.jsonl': '{"type":"base","view":"table"}\n', 'todo.md': `- [ ] sort [[Books]] [due ${DUE}]\n` }, 'Books.base.jsonl', 'Reading.base.jsonl'],
    ['a tasks base renamed', { 'T.base.jsonl': `{"type":"base","view":"table","mode":"tasks"}\n{"description":"Paint","due":"${DUE}"}\n` }, 'T.base.jsonl', 'U.base.jsonl'],
    ['a linked file moved, in a link with a title', { 'b/src.md': 's', 'todo.md': `- [ ] read [it](b/src.md "v1.2") [due ${DUE}]\n` }, 'b/src.md', 'c/src.md'],
    ['a linked file with a space and a bracket in its name', { 'Report (old).md': 'r', 'todo.md': `- [ ] read [r](<Report (old).md>) [due ${DUE}]\n` }, 'Report (old).md', 'Plan (old).md'],
    ['a folder with a note and the file it links to', { 'work/src.md': 's', 'work/todo.md': `- [ ] read [[work/src]] [due ${DUE}]\n` }, 'work', 'home'],
]
for (const [name, files, from, to] of RUNS)
    test(`a daemon's run is put back and redone: ${name}`, async () => {
        const { vault } = await plannedVault(files)
        const was = stateOf(vault)
        const id = await runOf(vault, () => move(vault, from, to))
        const moved = stateOf(vault)
        expect(moved).not.toEqual(was)
        expect((await undoRun(vault, id)).left).toEqual([])
        expect(stateOf(vault)).toEqual(was)
        await redoRun(vault, id)
        expect(stateOf(vault)).toEqual(moved)
    }, 30_000)

test('a run that moved a block, put back, leaves it as the person has it now', async () => {
    const { vault } = await plannedVault({ 'todo.md': essay })
    const id = await runOf(vault, async () => {
        const input = await look(vault)
        const r = applyPlan(input, { type: 'base', view: 'calendar' }, [{ task: input.tasks[0]!.task, date: '2030-01-09', start: '14:00', end: '15:00' }])
        writeFileSync(join(vault, CAL), serializeCalendarFile(r.frontmatter, r.events, 'jsonl', read(vault, CAL)))
        writeFileSync(join(vault, PLAN_STATE_FILE), JSON.stringify(r.after))
    })
    await undoRun(vault, id)
    expect(planView(await look(vault)).blocks).toMatchObject([{ date: '2030-01-08', movable: false }])
}, 30_000)

test('a run that swapped two tasks that differ in a link alone, put back, swaps no blocks', async () => {
    const [one, two] = ['ch1', 'ch2'].map(n => `- [ ] read [[${n}]] [due ${DUE}]\n`)
    const { vault } = await plannedVault({ 'todo.md': one! + two! })
    const was = stateOf(vault)
    const id = await runOf(vault, async () => writeFileSync(join(vault, 'todo.md'), two! + one!))
    await undoRun(vault, id)
    expect(stateOf(vault)).toEqual(was)
})

test('a run that wrote another link in a task, put back, gives its block to no other task', async () => {
    const { vault } = await plannedVault({ 'todo.md': `- [ ] [[Taxes]] [due ${DUE}]\n` })
    const was = stateOf(vault)
    const id = await runOf(vault, async () => writeFileSync(join(vault, 'todo.md'), `- [ ] [[Essay]] [due ${DUE}]\n`))
    await undoRun(vault, id)
    expect(stateOf(vault)).toEqual(was)
})

test('a long task with a link, and one with brackets in its address, follow a rename', async () => {
    const { vault } = await plannedVault({ 'src.md': 's', 'Study(2020).pdf': 'p', 'todo.md': `- [ ] read [[src]] ${'word '.repeat(60)} [due ${DUE}]\n- [ ] read [it](Study(2020).pdf) [due ${DUE}]\n` })
    await move(vault, 'src.md', 'source-book.md')
    await move(vault, 'Study(2020).pdf', 'read/Study(2021).pdf')
    const input = await look(vault)
    expect(planView(input).blocks.map(b => b.task)).toEqual(input.tasks.map(t => t.task))
})

test('a run that swapped two long tasks that begin alike, put back, swaps no blocks', async () => {
    const [one, two] = ['alpha', 'beta'].map(n => `- [ ] ${'word '.repeat(45)}${n} [due ${DUE}]\n`)
    const { vault } = await plannedVault({ 'todo.md': one! + two! })
    const was = stateOf(vault)
    const id = await runOf(vault, async () => writeFileSync(join(vault, 'todo.md'), two! + one!))
    await undoRun(vault, id)
    expect(stateOf(vault)).toEqual(was)
})

test('a run that moved a linked file and swapped its task with one alike, put back, swaps no blocks', async () => {
    const { vault } = await plannedVault({ 'x/src.md': 's', 'z/src.md': 'z', 'todo.md': `- [ ] read [[x/src]] [due ${DUE}]\n- [ ] read [[z/src]] [due ${DUE}]\n` })
    const was = stateOf(vault)
    const id = await runOf(vault, async () => {
        await move(vault, 'x/src.md', 'y/src.md')
        const lines = read(vault, 'todo.md').trim().split('\n')
        writeFileSync(join(vault, 'todo.md'), `${lines.reverse().join('\n')}\n`)
    })
    await undoRun(vault, id)
    expect(stateOf(vault)).toEqual(was)
})

test('a block follows its note, not a copy that a save left at the old name', async () => {
    const text = `- [ ] read [[work/src]] [due ${DUE}]\n`
    const { vault } = await plannedVault({ 'work/src.md': 's', 'work/todo.md': text })
    await moveWithLinks(vault, 'work', 'home', async () => {
        moveEntry(vault, 'work', 'home')
        mkdirSync(join(vault, 'work'))
        writeFileSync(join(vault, 'work/todo.md'), text)
    })
    const input = await look(vault)
    expect(planView(input).blocks[0]!.task).toBe(input.tasks.find(t => t.note === 'home/todo.md')!.task)
})

/** Puts back or redoes a run in a process of its own, killed outright after its `n`th file. False when it ended first. */
async function killedAfter(vault: string, id: string, what: 'undoRun' | 'redoRun', n: number): Promise<boolean> {
    const undo = join(import.meta.dir, '../src/daemonRuns/undo.ts')
    const code = `const u = await import(${JSON.stringify(undo)}); u.undoHooks.afterFile = n => { if (n === ${n}) process.kill(process.pid, 'SIGKILL') }; await u.${what}(${JSON.stringify(vault)}, ${JSON.stringify(id)}); process.exit(0)`
    const child = Bun.spawn([process.execPath, '-e', code], { env: process.env, stdout: 'ignore', stderr: 'ignore' })
    return (await child.exited) !== 0
}

for (const [name, files, from, to] of RUNS.filter(r => /^a (note renamed|linked file renamed|folder)/.test(r[0])))
    test(`put back and redone, each killed after every file and tried again: ${name}`, async () => {
        const { vault } = await plannedVault(files)
        const was = stateOf(vault)
        const id = await runOf(vault, () => move(vault, from, to))
        const moved = stateOf(vault)
        let kills = 0
        for (const [what, again, state] of [['undoRun', undoRun, was], ['redoRun', redoRun, moved]] as const) {
            // each try has fewer files left, and is cut after its first
            while (await killedAfter(vault, id, what, 1)) if (++kills > 20) throw new Error('it never ends')
            await again(vault, id).catch(() => {}) // done by then
            expect(stateOf(vault), what).toEqual(state)
        }
        expect(kills).toBeGreaterThan(1)
    }, 60_000)

for (const isKilled of [false, true]) {
    const how = isKilled ? ', put back in two tries' : ', put back'

    for (const [old, made] of [['alpha', 'beta'], ['a/index', 'b/index']] as const)
        test(`a run that deleted ${old} and made ${made} like it${how}, gives no block of the new one to the old`, async () => {
            const week = (n: string) => `# Week\n\ngoals notes review plans people places ${n}\n- [ ] Review [due ${DUE}]\n`
            const { vault } = await plannedVault({ [`${old}.md`]: week('one'), 'b/z.md': `z\n- [ ] Review [due ${DUE}]\n`, 'todo.md': `- [ ] read [[${old}]] [due ${DUE}]\n` })
            const id = await runOf(vault, async () => {
                rmSync(join(vault, `${old}.md`))
                writeFileSync(join(vault, `${made}.md`), week('two'))
                writeFileSync(join(vault, 'todo.md'), `- [ ] read [[${made}]] [due ${DUE}]\n`)
            })
            const input = await look(vault)
            const tasks = input.tasks.filter(t => t.note !== 'b/z.md')
            writePlan(vault, applyPlan({ ...input, events: [], state: { v: 1, blocks: {} } }, { type: 'base', view: 'calendar' }, tasks.map((t, i) => ({ task: t.task, date: `2030-01-0${8 + i}`, start: '10:00', end: '11:00' }))))
            if (isKilled) while (await killedAfter(vault, id, 'undoRun', 1));
            await undoRun(vault, id).catch(() => {})
            expect(read(vault, 'todo.md')).toContain(`[[${old}]]`)
            expect(planView(await look(vault)).blocks.map(b => b.task)).toEqual([null, null])
        }, 30_000)

    test(`a run that made the next daily note of one it deleted${how}, gives no block of the new one to the old`, async () => {
        const day = (last: string) => `# Day\n\nbefore: [[${last}]]\n- [ ] Review [due ${DUE}]\n`
        const { vault } = await plannedVault({ 'd1.md': day('d0'), 'z.md': `z\n- [ ] Review [due ${DUE}]\n` })
        const id = await runOf(vault, async () => {
            rmSync(join(vault, 'd1.md'))
            writeFileSync(join(vault, 'd2.md'), day('d1'))
        })
        const input = await look(vault)
        const { task } = input.tasks.find(t => t.note === 'd2.md')!
        writePlan(vault, applyPlan({ ...input, events: [], state: { v: 1, blocks: {} } }, { type: 'base', view: 'calendar' }, [{ task, date: '2030-01-08', start: '10:00', end: '11:00' }]))
        if (isKilled) while (await killedAfter(vault, id, 'undoRun', 1));
        await undoRun(vault, id).catch(() => {})
        expect(planView(await look(vault)).blocks.map(b => b.task)).toEqual([null])
    }, 30_000)

    test(`a note the person wrote and deleted before a redo${isKilled ? ' in two tries' : ''} gives its block to no other task`, async () => {
        const { vault } = await plannedVault({ 'aaa.md': 'aaa one two', 'src.md': 's', 'todo.md': essay, 'third.md': essay })
        const id = await runOf(vault, async () => {
            await move(vault, 'aaa.md', 'abb.md')
            await move(vault, 'src.md', 'book.md')
            await move(vault, 'todo.md', 'tasks.md')
        })
        await undoRun(vault, id)
        renameSync(join(vault, 'todo.md'), join(vault, 'tasks.md'))
        writeFileSync(join(vault, 'todo.md'), `my own note\n${essay}`)
        const input = await look(vault)
        const { task } = input.tasks.find(t => t.note === 'todo.md')!
        writePlan(vault, applyPlan({ ...input, events: [], state: { v: 1, blocks: {} } }, { type: 'base', view: 'calendar' }, [{ task, date: '2030-01-09', start: '10:00', end: '11:00' }]))
        rmSync(join(vault, 'todo.md'))
        if (isKilled) expect(await killedAfter(vault, id, 'redoRun', 1)).toBe(true)
        await redoRun(vault, id)
        expect(existsSync(join(vault, 'book.md'))).toBe(true)
        expect(planView(await look(vault)).blocks.map(b => b.task)).toEqual([null])
    }, 30_000)

    test(`a note the person wrote and deleted between two put backs${how}, gives its block to no other task`, async () => {
        const { vault } = await plannedVault({ 'src.md': 's', 'todo.md': essay, 'third.md': essay })
        const id = await runOf(vault, async () => {
            await move(vault, 'todo.md', 'tasks.md')
            await move(vault, 'src.md', 'book.md')
        })
        await undoRun(vault, id)
        writeFileSync(join(vault, 'tasks.md'), `my own note\n${essay}`)
        const input = await look(vault)
        const kept = planView(input).blocks.map(b => ({ task: b.task!, date: b.date, start: b.start, end: b.end }))
        const task = input.tasks.find(t => t.note === 'tasks.md')!.task
        writePlan(vault, applyPlan(input, { type: 'base', view: 'calendar' }, [...kept, { task, date: '2030-01-09', start: '10:00', end: '11:00' }]))
        expect((await redoRun(vault, id)).left).not.toEqual([])
        rmSync(join(vault, 'tasks.md'))
        if (isKilled) while (await killedAfter(vault, id, 'undoRun', 1));
        await undoRun(vault, id).catch(() => {})
        expect(planView(await look(vault)).blocks.find(b => b.date === '2030-01-09')!.task).toBeNull()
    }, 30_000)

    test(`a task written in a note that a run had renamed${how}, keeps its block`, async () => {
        const extra = `- [ ] Extra [due ${DUE}]\n`
        const { vault } = await plannedVault({ 'other.md': extra, 'src.md': 's', 'todo.md': `- [ ] read [[src]] [due ${DUE}]\n` })
        const id = await runOf(vault, () => move(vault, 'todo.md', 'tasks.md'))
        writeFileSync(join(vault, 'tasks.md'), read(vault, 'tasks.md') + extra)
        const input = await look(vault)
        const task = input.tasks.find(t => t.note === 'tasks.md' && t.text === 'Extra')!.task
        const kept = input.events.map(e => ({ task: input.state.blocks[e.id]!.task, date: e.date, start: e.startTime!, end: e.endTime! }))
        writePlan(vault, applyPlan(input, { type: 'base', view: 'calendar' }, [...kept, { task, date: '2030-01-09', start: '10:00', end: '11:00' }]))
        if (isKilled) while (await killedAfter(vault, id, 'undoRun', 1));
        await undoRun(vault, id).catch(() => {})
        const now = await look(vault)
        const block = planView(now).blocks.find(b => b.date === '2030-01-09')!
        expect(now.tasks.find(t => t.task === block.task)?.note).toBe('todo.md')
    }, 30_000)
}
