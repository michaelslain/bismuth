// The rules of `bismuth calendar plan` (core/src/calendarPlan.ts): what is free, what may move, what is refused.
import { describe, expect, test } from 'bun:test'
import type { CalendarEvent } from '../src/calendar'
import {
    applyPlan,
    blockPrint,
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
