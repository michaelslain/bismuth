// The rules of `bismuth calendar plan` (core/src/calendarPlan.ts): what is free, what may move, what is refused.
import { describe, expect, test } from 'bun:test'
import type { CalendarEvent } from '../src/calendar'
import {
    applyPlan,
    blockPrint,
    calendarKey,
    doneTimes,
    eventsAsDrawn,
    forgetDeleted,
    hasOwnColumns,
    planProblems,
    planTasks,
    planView,
    readEntries,
    readHours,
    readPlanState,
    readWeekdays,
    refreshState,
    savePlan,
    shortHash,
    type PlanInput,
} from '../src/calendarPlan'
import { extractTasks } from '../src/taskParse'

// 2030-01-07 is a Monday
const MON = '2030-01-07'
const TUE = '2030-01-08'
const ev = (id: string, date: string, startTime?: string, endTime?: string, more: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id,
    title: id,
    date,
    startTime,
    endTime,
    ...more,
})
const tasks = planTasks(
    extractTasks('- [ ] Essay [due 2030-01-10] [high]\n- [ ] Call [due 2030-01-08]\n- [ ] Old [due 2030-01-01]\n- [x] Done [due 2030-01-10]\n- [ ] No date\n- [ ] Far [due 2030-03-01]\n', 'todo.md'),
)
const key = (text: string) => tasks.find(t => t.text === text)!.task
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
    window: { today: MON, minute: 10 * 60, days: 7, hours: [{ start: '09:00', end: '18:00' }], weekdays: [1, 2, 3, 4, 5] },
    tasks,
    calendar: 'cal.base.jsonl',
    events: [],
    others: [],
    otherCalendars: [],
    notes: { seen: ['todo.md'], someHidden: false },
    state: { v: 1, blocks: {} },
    ...over,
})
const at = (task: string, date: string, start: string, end: string) => ({ task: key(task), date, start, end })
/** The input after `entries` were planned into it. */
const planned = (i: PlanInput, entries: ReturnType<typeof at>[]): PlanInput => {
    expect(planProblems(i, entries)).toEqual([])
    const r = applyPlan(i, {}, entries)
    return { ...i, events: r.events, state: r.after }
}

test('a gap keeps minutes free around an event, and not around a block of the plan', () => {
    const i = input({ events: [ev('Lunch', TUE, '12:00', '13:00'), ev('Late', TUE, '17:50', '18:30')] })
    const near = { ...i, window: { ...i.window, gap: 15 } }
    expect(planView(near).free.find(f => f.date === TUE)!.slots).toEqual([
        { start: '09:00', end: '11:45' },
        { start: '13:15', end: '17:35' },
    ])
    const entries = [at('Essay', TUE, '10:00', '11:45'), at('Call', TUE, '09:00', '10:00')]
    expect(planProblems(near, entries)).toEqual([])
    expect(planProblems(i, [at('Essay', TUE, '11:00', '12:00')])).toEqual([])
    expect(planProblems(near, [at('Essay', TUE, '11:00', '12:00')])[0]).toContain('less than 15 minutes from "Lunch" (12:00-13:00)')
    expect(planProblems(near, [at('Essay', TUE, '13:10', '14:00')])[0]).toContain('less than 15 minutes from "Lunch"')
    expect(planProblems(near, [at('Essay', TUE, '11:30', '12:30')])[0]).toContain('covers "Lunch"')
})

test('a gap is not kept around a planned block that has started', () => {
    const first = planned(input({ window: { ...input().window, gap: 15 } }), [at('Essay', TUE, '09:00', '10:00'), at('Call', TUE, '10:00', '11:00')])
    const later = { ...first, window: { ...first.window, today: TUE, minute: 9 * 60 + 5 } }
    expect(planProblems(later, [at('Call', TUE, '10:00', '11:00')])).toEqual([])
    expect(planView(later).free[0]!.slots[0]!.start).toBe('10:00')
})

test('a wide gap around a later event takes the time before a block that stays too', () => {
    const first = planned(input(), [at('Essay', TUE, '10:30', '10:45')])
    // the block's note is hidden, so it stays, with no gap of its own
    const i = { ...first, events: [...first.events, ev('Exam', TUE, '11:00', '12:00')], tasks: [], notes: { seen: [], someHidden: true }, window: { ...first.window, gap: 60 } }
    expect(planView(i).free.find(f => f.date === TUE)!.slots).toEqual([
        { start: '09:00', end: '10:00' },
        { start: '13:00', end: '18:00' },
    ])
})

test('the block left of a task that was taken off may stay close to an event', () => {
    const i = planned(input({ events: [ev('Lunch', TUE, '12:00', '13:00')] }), [at('Essay', TUE, '11:00', '12:00'), at('Essay', TUE, '09:00', '10:00')])
    const left = { ...i, events: i.events.filter(e => e.startTime !== '09:00'), window: { ...i.window, gap: 15 } }
    expect(planProblems(left, [at('Essay', TUE, '11:00', '12:00')])).toEqual([])
    expect(planProblems(left, [at('Essay', TUE, '10:00', '11:00')])).toHaveLength(1)
})

test('tasks: open ones with a due date, with keys that hold while words and note do', () => {
    expect(tasks.map(t => t.text)).toEqual(['Essay', 'Call', 'Old', 'Far'])
    const moved = planTasks(extractTasks('\n\ntext\n- [ ] Essay [due 2031-01-01]\n- [ ] Essay [due 2031-01-02]\n', 'todo.md'))
    expect(moved[0]!.task).toBe(key('Essay'))
    expect(moved[1]!.task).toBe(`${key('Essay')}-2`)
})

describe('free time', () => {
    const slots = (i: PlanInput, date = TUE) => planView(i).free.find(f => f.date === date)?.slots.map(s => `${s.start}-${s.end}`)
    test('events of every calendar, a series, one without an end and one past midnight take time', () => {
        const i = input({
            events: [
                ev('a', TUE, '10:00', '11:00'),
                ev('daily', MON, '12:00', '12:30', { recurrence: { type: 'daily', startDate: MON, seriesId: 's' } as never }),
                ev('late', MON, '22:00', '09:30'),
            ],
            others: [ev('b', TUE, '10:30', '11:30'), ev('open', TUE, '15:00')],
        })
        expect(slots(i)).toEqual(['09:30-10:00', '11:30-12:00', '12:30-15:00', '16:00-18:00'])
    })
    test('today starts after now, a short gap is left out, a weekend is not planned, all day takes no time', () => {
        const i = input({ events: [ev('x', MON, '10:15', '17:50'), ev('trip', TUE)] })
        expect(slots(i, MON)).toBeUndefined()
        expect(slots(i)).toEqual(['09:00-18:00'])
        expect(slots(i, '2030-01-12')).toBeUndefined()
        expect(planView(i).allDay).toEqual([{ date: TUE, title: 'trip' }])
        expect(slots(input(), MON)).toEqual(['10:05-18:00'])
    })
    test('the view sorts the tasks out', () => {
        const v = planView(input())
        expect(v.tasks.map(t => t.text)).toEqual(['Essay', 'Call'])
        expect(v.overdue).toBe(1)
        expect(v.dueLater).toBe(1)
    })
})

test('a plan that breaks a rule is refused, each with its reason', () => {
    const i = input({ events: [ev('Lunch', TUE, '12:00', '13:00')], others: [ev('Gym', TUE, '17:00')] })
    const why = (e: ReturnType<typeof at>, k = i) => planProblems(k, [e]).join('; ')
    expect(why(at('Call', TUE, '12:30', '13:30'))).toContain('it covers "Lunch" (12:00-13:00)')
    expect(why(at('Call', TUE, '16:30', '17:15'))).toContain('it covers "Gym"')
    expect(why(at('Call', '2030-01-09', '09:00', '10:00'))).toContain('due date, 2030-01-08')
    expect(why(at('Call', MON, '09:00', '09:30'))).toContain('in the past')
    expect(why(at('Essay', TUE, '08:00', '09:30'))).toContain('outside 09:00-18:00')
    expect(why(at('Essay', TUE, '09:00', '09:05'))).toContain('at least 15 minutes')
    expect(why(at('Essay', TUE, '10:00', '09:00'))).toContain('at least 15 minutes')
    expect(why({ ...at('Essay', TUE, '09:00', '10:00'), task: 'nope' })).toContain('no open task')
    expect(planProblems(i, [at('Essay', TUE, '09:00', '10:00'), at('Call', TUE, '09:30', '10:30')]).join()).toContain('overlaps the block')
    // back to back is fine
    expect(planProblems(i, [at('Essay', TUE, '11:00', '12:00'), at('Call', TUE, '13:00', '14:00')])).toEqual([])
    expect(readEntries([{ task: 'a', date: '2030-02-30', start: '9:00', end: '10:00', title: 'x' }])).toMatchObject({
        problems: [expect.stringContaining('title'), expect.stringContaining('date'), expect.stringContaining('start')],
    })
    expect(readEntries({})).toHaveProperty('problems')
})

describe('blocks', () => {
    test('a plan adds, keeps, moves with the same id and removes, and every other event stays as it is', () => {
        const mine = [ev('Lunch', TUE, '12:00', '13:00', { extra: { color: 'red' } }), ev('trip', TUE)]
        let i = planned(input({ events: mine }), [at('Essay', TUE, '09:00', '10:00'), at('Essay', TUE, '10:00', '11:00'), at('Call', TUE, '13:00', '13:30')])
        const ids = planView(i).blocks.map(b => b.id)
        const r = applyPlan(i, {}, [at('Essay', TUE, '09:00', '10:00'), at('Essay', '2030-01-09', '09:00', '10:00')])
        expect({ kept: r.kept, moved: r.moved.length, removed: r.removed.length, added: r.added.length }).toEqual({ kept: 1, moved: 1, removed: 1, added: 0 })
        expect(r.moved[0]!.event.id).toBe(ids[1]!)
        expect(r.events.slice(0, 2)).toEqual(mine)
        i = { ...i, events: r.events, state: r.after }
        expect(planView(i).blocks.every(b => b.movable)).toBe(true)
    })

    test('a block the person moved, retitled or described is theirs: it stays and takes time', () => {
        const i = planned(input(), [at('Essay', TUE, '09:00', '10:00')])
        for (const change of [{ startTime: '11:00', endTime: '12:00' }, { title: 'Mine' }, { description: 'bring notes' }, { recurrence: { type: 'daily', startDate: TUE } as never }]) {
            const theirs = { ...i, events: [{ ...i.events[0]!, ...change }] }
            expect(planView(theirs).blocks[0]).toMatchObject({ movable: false })
            const e = theirs.events[0]!
            expect(applyPlan(theirs, {}, []).events).toEqual([e])
            expect(planProblems(theirs, [{ ...at('Call', TUE, '09:00', '10:00'), start: e.startTime!, end: e.endTime! }]).join()).toContain('covers')
        }
    })

    test('a block that started stays; the block of a finished task goes', () => {
        const i = planned(input(), [at('Essay', MON, '11:00', '12:00'), at('Call', TUE, '09:00', '09:30')])
        const later = { ...i, window: { ...i.window, minute: 11 * 60 }, tasks: tasks.filter(t => t.text !== 'Call') }
        expect(planView(later).blocks.map(b => [b.title, b.task === null, b.movable])).toEqual([['Essay', false, false], ['Call', true, true]])
        expect(applyPlan(later, {}, []).events.map(e => e.title)).toEqual(['Essay'])
    })

    test('a task whose block was deleted is left off until its due date changes or it is asked for again', () => {
        const i = planned(input(), [at('Essay', TUE, '09:00', '10:00'), at('Essay', TUE, '10:00', '11:00')])
        const gone = { ...i, events: i.events.slice(1) }
        expect(planView(gone).tasks.map(t => t.text)).toEqual(['Call'])
        expect(planView(gone).takenOff.map(t => t.text)).toEqual(['Essay'])
        expect(planProblems(gone, [at('Essay', TUE, '15:00', '16:00')]).join()).toContain('deleted its block')
        expect(planProblems(gone, [at('Essay', TUE, '10:00', '11:00')])).toEqual([]) // the other one may stay
        const later = { ...gone, tasks: tasks.map(t => (t.text === 'Essay' ? { ...t, due: '2030-01-11' } : t)) }
        expect(planView(later).takenOff).toEqual([])
        const again = { ...gone, state: forgetDeleted(gone.state, gone.calendar, gone.events) }
        expect(planView(again).takenOff).toEqual([])
    })

    test('a write cut short leaves nothing that reads as deleted, and nothing movable that was not written', () => {
        const i = planned(input(), [at('Essay', TUE, '09:00', '10:00')])
        const next = [at('Essay', TUE, '14:00', '15:00'), at('Call', TUE, '09:00', '10:00')]
        const r = applyPlan(i, {}, next)
        // the state was saved, the calendar was not
        const cut = { ...i, state: r.before }
        expect(planView(cut).takenOff).toEqual([])
        expect(planView(cut).blocks).toMatchObject([{ movable: false, start: '09:00' }])
        // both were saved, the last state was not
        const late = { ...i, events: r.events, state: r.before }
        expect(planView(late).blocks.every(b => b.movable)).toBe(true)
        // no state at all: every block is the person's
        expect(planView({ ...i, state: readPlanState('{"v":1,"blocks":{"a":5}}') }).blocks[0]!.movable).toBe(false)
        expect(readPlanState('half a fi').blocks).toEqual({})
    })

    test('a task that moved to another note keeps its block', () => {
        const i = planned(input(), [at('Essay', TUE, '09:00', '10:00')])
        const there = { ...i, tasks: planTasks(extractTasks('- [ ] Essay [due 2030-01-10]', 'other.md')) }
        expect(planView(there).blocks[0]).toMatchObject({ task: there.tasks[0]!.task, movable: true })
    })

    test('the category is declared once and the colour of a block is no change of the person', () => {
        const fm = applyPlan(input(), { view: 'calendar' }, [at('Essay', TUE, '09:00', '10:00')]).frontmatter
        expect(fm.categories).toHaveLength(1)
        expect(applyPlan(input(), fm, [at('Essay', TUE, '09:00', '10:00')]).frontmatter).toBe(fm)
        const e = ev('a', TUE, '09:00', '10:00')
        expect(blockPrint({ ...e, category: 'x' })).toBe(blockPrint(e))
    })
})

test('hours, weekdays and a calendar with columns of its own', () => {
    expect(readHours('13:00-18:00, 9:00-12:00')).toEqual([{ start: '09:00', end: '12:00' }, { start: '13:00', end: '18:00' }])
    for (const bad of ['', '9', '18:00-09:00', '09:00-12:00,11:00-13:00', '09:00-10:00-11:00', '25:00-26:00']) expect(readHours(bad)).toBeUndefined()
    expect(readWeekdays('fri-mon,wed')).toEqual([0, 1, 3, 5, 6])
    expect(readWeekdays('Monday')).toEqual([1])
    for (const bad of ['', 'someday', 'mon-', 'mon-wed-fri']) expect(readWeekdays(bad)).toBeUndefined()
    expect(eventsAsDrawn({ dateField: 'when' }, [ev('a', '', '09:00', undefined, { extra: { when: TUE } })])[0]!.date).toBe(TUE)
})

test('a task without words is not planned, and one that is very long is cut where it is shown', () => {
    const long = 'x'.repeat(500)
    const plan = (d: string) => planTasks(extractTasks(`- [ ] ${d} [due ${TUE}]\n`, 'a.md'))
    expect(plan(' ')).toEqual([])
    expect(plan(long)[0]!.text).toBe(`${'x'.repeat(200)}…`)
    expect(plan(long)[0]!.task).not.toBe(plan(`${long}y`)[0]!.task)
})

describe('nothing of the person is covered', () => {
    const covers = (over: Partial<PlanInput>) => planProblems(input(over), [at('Essay', TUE, '09:00', '10:00')]).join()
    test('an event time written without a zero is read as the calendar draws it', () => {
        expect(covers({ events: [ev('Dentist', TUE, '9:00', '10:00')] })).toContain('covers "Dentist" (09:00-10:00)')
        expect(covers({ others: [ev('Long', TUE, '8:00', '9:30')] })).toContain('covers "Long" (08:00-09:30)')
        expect(planView(input({ events: [ev('odd', TUE, 'noon')] })).allDay).toEqual([{ date: TUE, title: 'odd' }])
    })
    test('a calendar with its settings in a views list', () => {
        const config = { type: 'base', views: [{ type: 'calendar', dateField: 'when', startTimeField: 'from', endTimeField: 'to' }] }
        expect(hasOwnColumns(config)).toBe(true)
        expect(covers({ others: eventsAsDrawn(config, [ev('Exam', '', undefined, undefined, { extra: { when: TUE, from: '09:00', to: '12:00' } })]) })).toContain('covers "Exam"')
    })
})

describe('a deleted block stays off', () => {
    const two = planned(input(), [at('Essay', TUE, '09:00', '10:00'), at('Call', TUE, '10:00', '11:00')])
    const off = (i: PlanInput) => planView({ ...i, state: refreshState(i) }).takenOff.map(t => t.text)
    const noEssay = { ...two, events: two.events.filter(e => e.title !== 'Essay') }
    test('after the calendar is renamed, but not for a block of another calendar', () => {
        expect(off({ ...noEssay, calendar: 'renamed.base.jsonl' })).toEqual(['Essay'])
        expect(off({ ...noEssay, calendar: 'copy.base.jsonl', otherCalendars: ['cal.base.jsonl'] })).toEqual([])
    })
    test('after its note is moved', () => {
        expect(off({ ...noEssay, tasks: planTasks(extractTasks('- [ ] Essay [due 2030-01-10]', 'there/todo.md')) })).toEqual(['Essay'])
    })
    test('when the due date had changed while the block stood', () => {
        const later = { ...two, tasks: tasks.map(t => (t.text === 'Essay' ? { ...t, due: '2030-01-11' } : t)) }
        const state = refreshState(later)
        expect(planView({ ...later, state, events: noEssay.events }).takenOff.map(t => t.text)).toEqual(['Essay'])
        expect(refreshState({ ...later, state })).toBe(state)
    })
})

test('a block after the window, or in another calendar, is listed and left alone', () => {
    const far = planned(input({ window: { ...input().window, days: 30 }, tasks: tasks.map(t => ({ ...t, due: '2030-02-01' })) }), [at('Essay', '2030-01-22', '09:00', '10:00')])
    const near = { ...far, window: { ...far.window, days: 7 } }
    expect(planView(near).blocks).toMatchObject([{ movable: false }])
    expect(applyPlan(near, {}, []).removed).toEqual([])
    expect(planView({ ...far, calendar: 'b', events: [], others: far.events }).blocks).toMatchObject([{ title: 'Essay', movable: false }])
})

test('a task hidden from the daemon is not named, and a session that cannot see it leaves the block', () => {
    const i = planned(input({ tasks: tasks.map(t => ({ ...t, private: true as const })) }), [at('Essay', TUE, '09:00', '10:00')])
    expect(JSON.stringify(i.events)).not.toMatch(/Essay|todo/)
    expect(planView(i).blocks).toMatchObject([{ movable: true }])
    const daemon = { ...i, tasks: [], notes: { seen: [], someHidden: true } }
    expect(planView(daemon).blocks).toMatchObject([{ task: null, movable: false }])
    expect(applyPlan(daemon, {}, []).removed).toEqual([])
})

test('a movable block that cannot stay says why', () => {
    const i = planned(input(), [at('Essay', TUE, '09:00', '10:00'), at('Call', TUE, '10:00', '11:00')])
    const problems = (over: Partial<PlanInput>) => planView({ ...i, ...over }).blocks.map(b => b.problem)
    expect(problems({})).toEqual([undefined, undefined])
    const busy = { events: [...i.events, ev('Landlord', TUE, '09:00', '09:45')] }
    expect(problems(busy)).toEqual(['it covers "Landlord" (09:00-09:45)', undefined])
    expect(problems({ ...busy, window: { ...i.window, gap: 20 } })[1]).toBe('it is less than 20 minutes from "Landlord" (09:00-09:45)')
    expect(problems({ tasks: tasks.filter(t => t.text !== 'Call') })).toEqual([undefined, 'no open task with a due date has this key'])
    // a block of the person's own is theirs to clash
    expect(planView({ ...i, ...busy, state: { v: 1, blocks: {} } }).blocks.every(b => !b.movable && b.problem === undefined)).toBe(true)
})

test('a block follows its task to another note, also when a second task then gets its words', () => {
    const paint = (...notes: string[]) => notes.flatMap(n => planTasks(extractTasks('- [ ] Paint [due 2030-01-10]\n', n)))
    const start = input({ tasks: paint('a.md') })
    const r = applyPlan(start, {}, [{ task: start.tasks[0]!.task, date: TUE, start: '09:00', end: '10:00' }])
    const moved = { ...start, events: r.events, state: r.after, tasks: paint('b.md') }
    const twin = { ...moved, state: refreshState(moved), tasks: paint('b.md', 'c.md') }
    expect(planView(twin).blocks).toMatchObject([{ task: twin.tasks[0]!.task, movable: true }])
    expect(planView(twin).blocks[0]!.problem).toBeUndefined()
})

test('a private block follows its task to another note, and goes when the task is done', () => {
    const secret = (note: string) => planTasks(extractTasks('- [ ] Essay [due 2030-01-10]\n', note)).map(t => ({ ...t, private: true as const }))
    const start = input({ tasks: secret('a.md') })
    const r = applyPlan(start, {}, [{ task: start.tasks[0]!.task, date: TUE, start: '09:00', end: '10:00' }])
    const i = { ...start, events: r.events, state: r.after }
    const moved = { ...i, tasks: secret('b.md') }
    expect(planView(moved).blocks).toMatchObject([{ task: moved.tasks[0]!.task, movable: true }])
    expect(applyPlan({ ...i, tasks: [] }, {}, []).removed).toHaveLength(1)
})

test('a session leaves the block of a task hidden from it, whatever other task has its words', () => {
    const i = planned(input(), [at('Essay', TUE, '09:00', '10:00')])
    const hidden = { ...i, notes: { seen: ['open.md'], someHidden: true }, tasks: planTasks(extractTasks('- [ ] Essay [due 2030-01-11]', 'open.md')) }
    expect(refreshState(hidden)).toBe(hidden.state)
    expect(planView(hidden).blocks).toMatchObject([{ movable: false }])
    expect(applyPlan(hidden, {}, []).removed).toEqual([])
    // the task is done in a note the session sees
    expect(planView({ ...hidden, notes: { seen: ['todo.md'], someHidden: true }, tasks: [] }).blocks).toMatchObject([{ movable: true }])
})

test('the block of a repeating task', () => {
    const gym = (due: string) => planTasks(extractTasks(`- [ ] Gym [due ${due}] [every week]\n`, 'todo.md'))
    const start = input({ tasks: gym(TUE) })
    const entry = { task: start.tasks[0]!.task, date: TUE, start: '09:00', end: '10:00' }
    const r = applyPlan(start, {}, [entry])
    const next = { ...start, events: r.events, state: r.after, tasks: gym('2030-01-15') }
    // put off: its block may stay. done: its block has nothing left to be for
    expect(planView({ ...next, state: refreshState(next) }).blocks[0]!.problem).toBeUndefined()
    const done = doneTimes(extractTasks(`- [x] Gym [due ${TUE}] [every week] [done ${MON}]\n`, 'todo.md'))
    expect(planView({ ...next, done, state: refreshState(next) }).blocks[0]!.problem).toContain('due again on 2030-01-15')
    expect(doneTimes(extractTasks(`- [-] Gym [due ${TUE}] [every week]\n`, 'todo.md'))).toEqual(done)
    expect(planView({ ...next, tasks: start.tasks }).blocks[0]!.problem).toBeUndefined()
    // put off by a day while a twin of it was done: its block is still for it
    const late = { ...next, tasks: gym('2030-01-09') }
    const twins = planTasks(extractTasks('- [ ] Gym [due 2030-01-09] [every week]\n- [ ] Gym [due 2030-01-15] [every week]\n', 'todo.md'))
    expect(planView({ ...late, tasks: twins, done }).blocks[0]!.problem).toBeUndefined()
    // done, and the next time then moved closer: deleting the old block does not take that time off
    const closer = { ...next, tasks: gym('2030-01-14'), done }
    expect(planView({ ...closer, state: refreshState(closer) }).blocks[0]!.problem).toContain('due again on 2030-01-14')
    expect(planView({ ...closer, state: refreshState(closer), events: [] }).takenOff).toEqual([])
    // put off, then done: the date it was put off to is the one that was done
    const lateDone = doneTimes(extractTasks('- [x] Gym [due 2030-01-09] [every week]\n', 'todo.md'))
    expect(planView({ ...late, state: refreshState(late), tasks: gym('2030-01-16'), done: lateDone }).blocks[0]!.problem).toContain('due again')
    // a task that does not repeat has no next time
    expect(doneTimes(extractTasks(`- [x] Gym [due ${TUE}]\n`, 'todo.md'))).toEqual([])
    // done, then its block deleted: the next time is free to plan
    expect(planView({ ...next, state: refreshState(next), events: [] }).takenOff).toEqual([])
    // kept for the next time, then deleted: that one is off
    expect(planView({ ...next, state: applyPlan(next, {}, [entry]).after, events: [] }).takenOff).toHaveLength(1)
})

test('a write whose last step was cut off is made good, so deleting the block still takes the task off', () => {
    const r = applyPlan(input(), {}, [at('Essay', TUE, '09:00', '10:00')])
    const cut = { ...input(), events: r.events, state: r.before }
    expect(planView({ ...cut, state: refreshState(cut), events: [] }).takenOff.map(t => t.text)).toEqual(['Essay'])
})

test('a calendar that cannot be written leaves the state as it was', async () => {
    const i = planned(input(), [at('Essay', TUE, '09:00', '10:00')])
    const saved: PlanInput['state'][] = []
    const io = { state: async (s: PlanInput['state']) => void saved.push(s), calendar: () => Promise.reject(new Error('disk full')) }
    await expect(savePlan(applyPlan(i, {}, []), i.state, io)).rejects.toThrow('disk full')
    expect(saved.at(-1)).toBe(i.state)
})

describe('a note that moves to another folder', () => {
    const at = (path: string, words: string) => planTasks(extractTasks(`- [ ] ${words} [due 2030-01-10]\n`, path))
    const entry = (task: string, start: string, end: string) => ({ task, date: TUE, start, end })
    test('its block may still be moved, and its task is not planned twice', () => {
        const was = at('work/todo.md', 'read [the source](src.md) and [[notes|n]]')
        const i = planned(input({ tasks: was, notes: { seen: ['work/todo.md'], someHidden: false } }), [entry(was[0]!.task, '10:00', '11:00')])
        const tasks = at('home/todo.md', 'read [the source](../work/src.md) and [[notes|n]]')
        const events = i.events.map(e => ({ ...e, description: e.description!.replace('work/todo', 'home/todo') }))
        const now = { ...i, tasks, events, notes: { seen: ['home/todo.md'], someHidden: false } }
        const view = planView({ ...now, state: refreshState(now) })
        expect(view.blocks).toMatchObject([{ task: tasks[0]!.task, movable: true }])
    })
    test('a block printed with its links whole is still as it was written', () => {
        const e = { ...ev('b', TUE, '10:00', '11:00'), title: 'Essay', description: 'Planned from [[work/todo]], due 2030-01-10.', extra: { plannedFor: key('Essay') } }
        const print = shortHash(JSON.stringify([e.title, e.date, '10:00', '11:00', '', '', e.description, 0]))
        expect(print).not.toBe(blockPrint(e))
        const block = { calendar: calendarKey('cal.base.jsonl'), task: key('Essay'), due: '2030-01-10', words: shortHash('Essay'), note: shortHash('todo.md'), print }
        expect(planView(input({ events: [e], state: { v: 1, blocks: { b: block } } })).blocks[0]!.movable).toBe(true)
    })
    test('a task done in a note that is still there leaves its block to no other task', () => {
        const [math, bio] = [at('t.md', 'review [[math/README]]')[0]!, at('t.md', 'review [[bio/README]]')[0]!]
        const seen = { seen: ['t.md'], someHidden: false }
        const i = planned(input({ tasks: [math, bio], notes: seen }), [entry(math.task, '10:00', '11:00'), entry(bio.task, '11:00', '12:00')])
        expect(planView({ ...i, tasks: [bio] }).blocks.map(b => b.task)).toEqual([null, bio.task])
        // nor where the note is gone and one of another folder has a task that reads like it
        const other = at('bio/t.md', 'review [[bio/README]] [x](a.md)')
        const was = planned(input({ tasks: at('math/t.md', 'review [[math/README]] [x](a.md)') }), [entry(at('math/t.md', 'review [[math/README]] [x](a.md)')[0]!.task, '10:00', '11:00')])
        expect(planView({ ...was, tasks: other, notes: { seen: ['bio/t.md'], someHidden: false } }).blocks.map(b => b.task)).toEqual([null])
        const deleted = { ...i, tasks: [bio], events: i.events.slice(1) }
        expect(planView(deleted).takenOff).toEqual([])
    })
    test('a state that says nothing of where links lead still knows its tasks', () => {
        const [task] = at('todo.md', 'read [[work/notes]]')
        const block = { calendar: calendarKey('cal.base.jsonl'), task: task!.task, due: task!.due, words: shortHash(task!.text), note: shortHash('todo.md'), print: 'x' }
        const i = input({ tasks: [task!], state: { v: 1, blocks: { b: block } } })
        expect(planView(i).takenOff.map(t => t.task)).toEqual([task!.task])
        const event = { ...ev('b', TUE, '10:00', '11:00'), title: task!.text, extra: { plannedFor: task!.task } }
        expect(planView({ ...i, events: [event] }).blocks[0]!.task).toBe(task!.task)
    })
    test('a long task done leaves its block to none that begins like it', () => {
        const start = 'Prepare the slides of the talk '.repeat(6)
        const [one, two] = ['and then book the room', 'and then invoice the client'].map(end => at('todo.md', `${start}${end}`)[0]!)
        const i = planned(input({ tasks: [one!, two!] }), [entry(one!.task, '10:00', '11:00')])
        expect(planView({ ...i, tasks: [two!] }).blocks[0]!.task).toBeNull()
    })
    test('a note that moved keeps its block, also beside one of another folder that reads the same', () => {
        const words = 'read [the readme](README.md)'
        const [math, bio] = [at('math/todo.md', words)[0]!, at('bio/todo.md', words)[0]!]
        const i = planned(input({ tasks: [math, bio] }), [entry(math.task, '10:00', '11:00')])
        const moved = at('old/todo.md', 'read [the readme](../math/README.md)')[0]!
        const view = planView({ ...i, tasks: [moved, bio] })
        expect(view.blocks[0]!.task).toBe(moved.task)
        expect(JSON.stringify(view)).not.toContain('placed')
    })
    test('a long task is known after its note moved', () => {
        const long = 'words '.repeat(40)
        const was = at('work/todo.md', `[s](src.md) ${long}`)
        const i = planned(input({ tasks: was, notes: { seen: ['work/todo.md'], someHidden: false } }), [entry(was[0]!.task, '10:00', '11:00')])
        const tasks = at('home/todo.md', `[s](../work/src.md) ${long}`)
        expect(planView({ ...i, tasks, notes: { seen: ['home/todo.md'], someHidden: false } }).blocks[0]!.task).toBe(tasks[0]!.task)
    })
    test('links to other files, other web addresses and other words are other tasks', () => {
        const keys = ['read [[a]]', 'read [[b]]', '[x](https://a.org/1)', '[x](https://b.org/1)', '[x](a.md)', '[y](a.md)'].map(w => at('t.md', w)[0]!.task)
        expect(new Set(keys).size).toBe(6)
    })
    test('a repeating task whose note moved keeps its block when it is put off, and says so when it was done', () => {
        const words = (path: string, link: string, due: string, box = ' ') => extractTasks(`- [${box}] read [it](${link}) [due ${due}] [every week]\n`, path)
        const was = planTasks(words('work/todo.md', 'src.md', TUE))
        const i = planned(input({ tasks: was, notes: { seen: ['work/todo.md'], someHidden: false } }), [entry(was[0]!.task, '10:00', '11:00')])
        const after = (due: string, done: string[] = []) => {
            const now = { ...i, tasks: planTasks(words('home/todo.md', '../work/src.md', due)), done, notes: { seen: ['home/todo.md'], someHidden: false } }
            return planView({ ...now, state: refreshState(now) }).blocks[0]!
        }
        expect(after('2030-01-09')).toMatchObject({ movable: true })
        expect(after('2030-01-09').problem).toBeUndefined()
        expect(after('2030-01-15', doneTimes(words('home/todo.md', '../work/src.md', TUE, 'x'))).problem).toContain('due again')
    })
})

describe('which task a block is for', () => {
    const lines = (path: string, text: string) => planTasks(extractTasks(text, path))
    const PAINT = '- [ ] Paint [due 2030-01-10]\n'
    const seen = (...paths: string[]) => ({ seen: paths, someHidden: false })
    const entry = (task: string, start: string, end: string) => ({ task, date: TUE, start, end })

    test('a new task with the words of one that was moved away does not take its block', () => {
        const start = input({ tasks: lines('a.md', PAINT), notes: seen('a.md', 'b.md') })
        const i = planned(start, [entry(start.tasks[0]!.task, '09:00', '10:00')])
        const moved = { ...i, tasks: lines('b.md', PAINT) }
        const state = refreshState(moved)
        const both = { ...moved, state, tasks: [...lines('a.md', PAINT), ...moved.tasks] }
        expect(both.tasks[0]!.task).toBe(start.tasks[0]!.task)
        expect(planView(both).blocks.map(b => b.task)).toEqual([moved.tasks[0]!.task])
        expect(refreshState(both)).toBe(state)
        // its block deleted: the moved task is off, the new one is not
        expect(planView({ ...both, events: [] }).takenOff.map(t => t.note)).toEqual(['b.md'])
    })

    test('two lines with the same words keep a block each when their note is moved', () => {
        const start = input({ tasks: lines('a.md', PAINT + PAINT), notes: seen('a.md') })
        const i = planned(start, start.tasks.map((t, n) => entry(t.task, `${n + 10}:00`, `${n + 11}:00`)))
        const moved = { ...i, tasks: lines('x/a.md', PAINT + PAINT), notes: seen('x/a.md') }
        const view = planView({ ...moved, state: refreshState(moved) })
        expect(view.blocks.map(b => b.task)).toEqual(moved.tasks.map(t => t.task))
        expect(view.blocks.some(b => b.problem)).toBe(false)
        // in two notes nothing tells them apart
        const apart = { ...i, tasks: [...lines('x.md', PAINT), ...lines('y.md', PAINT)], notes: seen('x.md', 'y.md') }
        expect(planView(apart).blocks.map(b => b.task)).toEqual([null, null])
    })

    test('two long lines that begin alike are not taken for the same words', () => {
        const long = (end: string) => `- [ ] ${'words '.repeat(40)}${end} [due 2030-01-10]\n`
        const start = input({ tasks: lines('a.md', long('one') + long('two')), notes: seen('a.md') })
        const i = planned(start, [entry(start.tasks[1]!.task, '10:00', '11:00')])
        expect(planView({ ...i, tasks: lines('x/a.md', long('one') + long('two')), notes: seen('x/a.md') }).blocks[0]!.task).toBeNull()
    })

    test('the block of a file that is gone stays while a base does not read, unless its task is elsewhere', () => {
        const start = input({ tasks: lines('T.base.jsonl', PAINT), notes: seen('T.base.jsonl') })
        const i = planned(start, [entry(start.tasks[0]!.task, '09:00', '10:00')])
        const moved = { ...i, tasks: [], notes: { ...seen('x/T.base.jsonl'), unread: ['x/T.base.jsonl'] } }
        expect(planView(moved).blocks).toMatchObject([{ task: null, movable: false }])
        expect(applyPlan(moved, {}, []).removed).toEqual([])
        expect(planView({ ...moved, notes: seen('x/T.base.jsonl') }).blocks[0]!.movable).toBe(true)
        const tasks = lines('n.md', PAINT)
        expect(planView({ ...moved, tasks }).blocks).toMatchObject([{ task: tasks[0]!.task, movable: true }])
        // its file is there and was read
        expect(planView({ ...moved, notes: { ...moved.notes, seen: ['T.base.jsonl', 'x/T.base.jsonl'] } }).blocks[0]!.movable).toBe(true)
    })
    test('of lines alike in a note that moved, a block goes to the one due when its own was', () => {
        const due = (...days: string[]) => days.map(d => `- [ ] Paint [due 2030-01-${d}]\n`).join('')
        const start = input({ tasks: lines('a.md', due('09', '10', '11')), notes: seen('a.md') })
        const i = planned(start, start.tasks.map((t, n) => entry(t.task, `${n + 10}:00`, `${n + 11}:00`)))
        const moved = { ...i, tasks: lines('x/a.md', due('10', '11')), notes: seen('x/a.md') }
        expect(planView(moved).blocks.map(b => b.task)).toEqual([null, ...moved.tasks.map(t => t.task)])
    })

    test('a note that another program moved, and moved back after a plan was read, keeps its block beside a twin', () => {
        const start = input({ tasks: [...lines('a.md', PAINT), ...lines('c.md', PAINT)], notes: seen('a.md', 'c.md') })
        const i = planned(start, [entry(start.tasks[0]!.task, '09:00', '10:00')])
        const away = { ...i, tasks: lines('b.md', PAINT), notes: seen('b.md') }
        const back = { ...i, state: refreshState(away) }
        expect(back.state).not.toBe(i.state)
        expect(planView(back).blocks[0]!.task).toBe(start.tasks[0]!.task)
        expect(applyPlan(back, {}, [entry(start.tasks[0]!.task, '09:00', '10:00')]).kept).toBe(1)
    })
})
