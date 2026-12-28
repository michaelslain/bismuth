import { test, expect } from 'bun:test'
import { placedDate, daysLate, placeRows, placementField, isTaskLine, taskRowRef } from './taskPlacement'
import type { Row } from '../../../core/src/bases/types'
import type { PlacedTask } from './taskPlacement'

const row = (note: Record<string, unknown>): Row =>
    ({ file: { path: 'f.md', name: 'f' }, note, formula: {} }) as unknown as Row

test('scheduled places the row, due is the fallback', () => {
    expect(placedDate(row({ scheduled: '2026-09-12', due: '2026-09-14' }))).toBe('2026-09-12')
    expect(placedDate(row({ due: '2026-09-14' }))).toBe('2026-09-14')
    expect(placedDate(row({}))).toBeUndefined()
})

test('an explicit dateField pins the view and disables the fallback', () => {
    expect(placedDate(row({ scheduled: '2026-09-12', due: '2026-09-14' }), 'due')).toBe('2026-09-14')
    expect(placedDate(row({ scheduled: '2026-09-12' }), 'due')).toBeUndefined()
})

test('reads note.placed rather than recomputing scheduled ?? due', () => {
    // note.placed disagrees with scheduled/due on purpose, to prove the function trusts
    // the field taskRow.ts already computed instead of deriving its own answer.
    expect(placedDate(row({ scheduled: '2026-09-01', due: '2026-09-02', placed: '2099-01-01' }))).toBe(
        '2099-01-01',
    )
})

test('an empty-string date is treated as absent, not as an early day', () => {
    expect(placedDate(row({ due: '' }))).toBeUndefined()
    const placed = placeRows([row({ due: '', resolved: false })], '2026-09-08')
    expect(placed.size).toBe(0)
})

test('a null note.placed falls through to scheduled instead of being read literally', () => {
    expect(placedDate(row({ placed: null, scheduled: '2026-09-01' }))).toBe('2026-09-01')
})

test('a non-string note.placed is treated as absent, not returned as-is', () => {
    expect(placedDate(row({ placed: 42 }))).toBeUndefined()
})

test('an explicit dateField naming an invalid value is unplaced, not the raw value', () => {
    expect(placedDate(row({ due: '' }), 'due')).toBeUndefined()
})

test('an unresolved task placed in the future stays on its own future day', () => {
    const placed = placeRows([row({ due: '2026-09-10', resolved: false })], '2026-09-08')
    expect(placed.get('2026-09-10')).toHaveLength(1)
    expect(placed.get('2026-09-08')).toBeUndefined()
})

test('a resolved task placed in the future stays on its own future day', () => {
    const placed = placeRows([row({ due: '2026-09-10', resolved: true })], '2026-09-08')
    expect(placed.get('2026-09-10')).toHaveLength(1)
    expect(placed.get('2026-09-08')).toBeUndefined()
})

test('an unfinished past task lands on today, carrying how late it is', () => {
    const placed = placeRows(
        [
            row({ due: '2026-09-06', resolved: false }),
            row({ due: '2026-09-08', resolved: false }),
        ],
        '2026-09-08',
    )
    expect(placed.get('2026-09-06')).toBeUndefined()
    expect(placed.get('2026-09-08')!.map(p => p.late)).toEqual([2, 0])
})

test('a FINISHED past task stays on its own day', () => {
    const placed = placeRows([row({ due: '2026-09-06', resolved: true })], '2026-09-08')
    expect(placed.get('2026-09-06')).toHaveLength(1)
    expect(placed.get('2026-09-08')).toBeUndefined()
})

test('a cancelled task is on no day, whether past, today or ahead, and is back once reopened', () => {
    const today = '2026-09-08'
    const days = ['2026-09-06', today, '2026-09-10']
    const as = (status: string, resolved: boolean) => days.map(due => row({ due, status, resolved }))
    expect(placeRows(as('cancelled', true), today).size).toBe(0)
    expect(placeRows(as('cancelled', true), today, 'due').size).toBe(0)
    expect([...placeRows(as('done', true), today).keys()]).toEqual(days)

    const prev = placeRows(as('cancelled', true), today)
    const reopened = placeRows(as('todo', false), today, undefined, prev)
    expect(reopened.get(today)!.map(t => t.late)).toEqual([2, 0])
    expect(reopened.get('2026-09-10')).toHaveLength(1)
})

test('a task placed exactly on today is not late', () => {
    const placed = placeRows([row({ due: '2026-09-08', resolved: false })], '2026-09-08')
    expect(placed.get('2026-09-08')![0].late).toBe(0)
})

test('a task with neither date appears in no bucket', () => {
    const placed = placeRows([row({ resolved: false })], '2026-09-08')
    expect(placed.size).toBe(0)
})

test('an explicit dateField with no fallback drops a row lacking that field', () => {
    const placed = placeRows([row({ scheduled: '2026-09-08', resolved: false })], '2026-09-08', 'due')
    expect(placed.size).toBe(0)
})

test('two tasks rolling onto today keep a stable, predictable order', () => {
    const a = row({ due: '2026-09-01', resolved: false })
    const b = row({ due: '2026-09-05', resolved: false })
    const placed = placeRows([a, b], '2026-09-08')
    expect(placed.get('2026-09-08')!.map(p => p.row)).toEqual([a, b])
})

test('daysLate counts whole days', () => {
    expect(daysLate('2026-09-06', '2026-09-08')).toBe(2)
    expect(daysLate('2026-09-08', '2026-09-08')).toBe(0)
})

// --- placementField: which field to REWRITE on a drag reschedule ---

test('placementField prefers scheduled, falls back to due', () => {
    expect(placementField(row({ scheduled: '2026-09-12', due: '2026-09-14' }))).toBe(
        'scheduled',
    )
    expect(placementField(row({ due: '2026-09-14' }))).toBe('due')
    expect(placementField(row({}))).toBeUndefined()
})

test('placementField honors an explicit dateField, with no fallback', () => {
    expect(
        placementField(row({ scheduled: '2026-09-12', due: '2026-09-14' }), 'due'),
    ).toBe('due')
    expect(placementField(row({ scheduled: '2026-09-12' }), 'due')).toBeUndefined()
})

test('placementField treats an invalid value as absent, same as placedDate', () => {
    expect(placementField(row({ due: '' }))).toBeUndefined()
    expect(placementField(row({ due: 42 }))).toBeUndefined()
})

test('placeRows attaches the placement field to every entry it buckets', () => {
    const placed = placeRows(
        [
            row({ scheduled: '2026-09-08', resolved: false }),
            row({ due: '2026-09-08', resolved: false }),
        ],
        '2026-09-08',
    )
    const entries = placed.get('2026-09-08')!
    expect(entries[0].field).toBe('scheduled')
    expect(entries[1].field).toBe('due')
})

test('a carried task still reports the ORIGINAL field it would be rewritten through', () => {
    const placed = placeRows(
        [row({ due: '2026-09-01', resolved: false })],
        '2026-09-08',
    )
    expect(placed.get('2026-09-08')![0].field).toBe('due')
})

// --- isTaskLine: the ONE predicate gating every WRITE (toggle, status, drag-reschedule) ---

test('isTaskLine requires a real markdown line number AND a resolvable placement field', () => {
    const t: PlacedTask = {
        row: row({ line: 3, scheduled: '2026-09-08' }),
        placed: '2026-09-08',
        late: 0,
        field: 'scheduled',
    }
    expect(isTaskLine(t)).toBe(true)
})

test('isTaskLine is false for a self-owned row with no source markdown line', () => {
    const t: PlacedTask = {
        row: row({ scheduled: '2026-09-08' }), // no note.line — a YAML row, not a checkbox line
        placed: '2026-09-08',
        late: 0,
        field: 'scheduled',
    }
    expect(isTaskLine(t)).toBe(false)
})

test('isTaskLine is false when the placement field could not be resolved, even with a line', () => {
    const t: PlacedTask = {
        row: row({ line: 3 }),
        placed: '2026-09-08',
        late: 0,
        field: undefined,
    }
    expect(isTaskLine(t)).toBe(false)
})

test('each day lists its most-overdue carried task first, then its own tasks in file order', () => {
    const today = '2026-09-13'
    const rows = [
        row({ scheduled: '2026-09-08', resolved: false, description: 'five late' }),
        row({ scheduled: '2026-09-13', resolved: false, description: 'own A' }),
        row({ scheduled: '2026-08-21', resolved: false, description: 'twenty-three late' }),
        row({ scheduled: '2026-09-13', resolved: false, description: 'own B' }),
        row({ scheduled: '2026-09-12', resolved: false, description: 'one late' }),
    ]
    const bucket = placeRows(rows, today).get(today)!
    expect(bucket.map(t => t.row.note.description)).toEqual([
        'twenty-three late',
        'five late',
        'one late',
        'own A',
        'own B',
    ])
    expect(bucket.map(t => t.late)).toEqual([23, 5, 1, 0, 0])
})

test('a day lists open tasks before resolved ones', () => {
    const rows = [
        row({ scheduled: '2026-09-20', resolved: true, description: 'b done' }),
        row({ scheduled: '2026-09-20', resolved: false, description: 'a todo' }),
    ]
    const bucket = placeRows(rows, '2026-09-13').get('2026-09-20')!
    expect(bucket.map(t => t.row.note.description)).toEqual(['a todo', 'b done'])
})

const lineRow = (file: string, note: Record<string, unknown>): Row =>
    ({ file: { path: `${file}.md`, name: file }, note: { line: 1, ...note }, formula: {} }) as unknown as Row

test('with several sources, resolved tasks sink below every open one, each half grouped by source in name order', () => {
    const day = '2026-09-20'
    const rows = [
        lineRow('work', { scheduled: day, resolved: false, description: 'work open' }),
        lineRow('work', { scheduled: day, resolved: true, description: 'work done' }),
        lineRow('home', { scheduled: day, resolved: false, description: 'home open 1' }),
        lineRow('home', { scheduled: day, resolved: true, description: 'home done' }),
        lineRow('work', { scheduled: day, resolved: false, description: 'work open 2' }),
        lineRow('home', { scheduled: day, resolved: false, description: 'home open 2' }),
    ]
    const bucket = placeRows(rows, '2026-09-13').get(day)!
    // Sources in name order, not first-seen: first-seen follows the feed, which reorders notes.
    expect(bucket.map(t => t.row.note.description)).toEqual([
        'home open 1',
        'home open 2',
        'work open',
        'work open 2',
        'home done',
        'work done',
    ])
})

test('categoryField decides the source groups', () => {
    const day = '2026-09-20'
    const rows = [
        lineRow('a', { scheduled: day, resolved: false, area: 'x', description: '1' }),
        lineRow('a', { scheduled: day, resolved: false, area: 'y', description: '2' }),
        lineRow('b', { scheduled: day, resolved: false, area: 'x', description: '3' }),
    ]
    const bucket = placeRows(rows, '2026-09-13', undefined, undefined, 'area').get(day)!
    expect(bucket.map(t => t.row.note.description)).toEqual(['1', '3', '2'])
})

test('a carried overdue task still leads today, ahead of the source groups', () => {
    const today = '2026-09-13'
    const rows = [
        lineRow('work', { scheduled: today, resolved: false, description: 'work today' }),
        lineRow('home', { scheduled: '2026-09-10', resolved: false, description: 'home late' }),
        lineRow('work', { scheduled: today, resolved: true, description: 'work done' }),
    ]
    const bucket = placeRows(rows, today).get(today)!
    expect(bucket.map(t => t.row.note.description)).toEqual(['home late', 'work today', 'work done'])
})

test('a day orders its tasks by note and line, whatever order the feed lists the notes in', () => {
    const at = (path: string, line: number, description: string): Row =>
        ({
            file: { path, name: path },
            note: { scheduled: '2026-09-20', resolved: false, description, line },
            formula: {},
        }) as unknown as Row
    const rows = [
        at('tasks/General.md', 2, 'water'),
        at('tasks/General.md', 5, 'buy milk'),
        at('tasks/Do Now.md', 0, 'pay rent'),
    ]
    const order = (feed: Row[]) =>
        placeRows(feed, '2026-09-13').get('2026-09-20')!.map(t => t.row.note.description)
    const expected = ['pay rent', 'water', 'buy milk']
    expect(order(rows)).toEqual(expected)
    // A write's patch moves the written note to the end of the feed; the day must not move.
    expect(order([rows[2], rows[0], rows[1]])).toEqual(expected)
    expect(order([rows[1], rows[2], rows[0]])).toEqual(expected)
})

// --- placeRows(prev): identity reuse for unchanged rows, so <For> keeps their DOM nodes ---

test('an unchanged row reuses its previous PlacedTask object', () => {
    const a = row({ scheduled: '2026-09-08', resolved: false, description: 'a' })
    const b = row({ scheduled: '2026-09-09', resolved: false, description: 'b' })
    const today = '2026-09-08'
    const prev = placeRows([a, b], today)
    const prevA = prev.get('2026-09-08')![0]
    const prevB = prev.get('2026-09-09')![0]

    const next = placeRows([a, b], today, undefined, prev)

    expect(next.get('2026-09-08')![0]).toBe(prevA)
    expect(next.get('2026-09-09')![0]).toBe(prevB)
})

test('a row whose Row object changed gets a new PlacedTask entry', () => {
    const a1 = row({ scheduled: '2026-09-08', resolved: false, description: 'a' })
    const today = '2026-09-08'
    const prev = placeRows([a1], today)
    const prevEntry = prev.get('2026-09-08')![0]

    // A different Row object, same field values — reconcileViewResult would only ever hand
    // this function a new object when the row itself actually changed, but placeRows must
    // not assume that: identity is the ONLY thing it trusts.
    const a2 = row({ scheduled: '2026-09-08', resolved: false, description: 'a' })
    const next = placeRows([a2], today, undefined, prev)
    const nextEntry = next.get('2026-09-08')![0]

    expect(nextEntry).not.toBe(prevEntry)
    expect(nextEntry.row).toBe(a2)
})

test('a same-row entry whose lateness changed against a new today gets a new entry', () => {
    const a = row({ scheduled: '2026-09-01', resolved: false, description: 'a' })
    const prev = placeRows([a], '2026-09-05')
    const prevEntry = prev.get('2026-09-05')![0]
    expect(prevEntry.late).toBe(4)

    const next = placeRows([a], '2026-09-08', undefined, prev)
    const nextEntry = next.get('2026-09-08')![0]

    expect(nextEntry).not.toBe(prevEntry)
    expect(nextEntry.late).toBe(7)
    expect(nextEntry.row).toBe(a)
})

test('placeRows(prev) still buckets and orders exactly like placeRows without prev', () => {
    const today = '2026-09-13'
    const rows = [
        row({ scheduled: '2026-09-08', resolved: false, description: 'five late' }),
        row({ scheduled: '2026-09-13', resolved: false, description: 'own A' }),
        row({ scheduled: '2026-08-21', resolved: false, description: 'twenty-three late' }),
        row({ scheduled: '2026-09-13', resolved: false, description: 'own B' }),
        row({ scheduled: '2026-09-12', resolved: false, description: 'one late' }),
    ]
    const withoutPrev = placeRows(rows, today)
    const prev = placeRows(rows.slice(0, 1), today)
    const withPrev = placeRows(rows, today, undefined, prev)

    expect([...withPrev.keys()]).toEqual([...withoutPrev.keys()])
    expect(withPrev.get(today)!.map(t => t.row.note.description)).toEqual(
        withoutPrev.get(today)!.map(t => t.row.note.description),
    )
    expect(withPrev.get(today)!.map(t => t.late)).toEqual(withoutPrev.get(today)!.map(t => t.late))
})

test('a reschedule of a task line carries what the line read, to find it again', () => {
    const task = { row: row({ line: 3, raw: '- [ ] a', scheduled: '2026-09-08' }), field: 'scheduled' } as PlacedTask
    expect(taskRowRef(task)).toEqual({ path: task.row.file.path, field: 'scheduled', line: 3, raw: '- [ ] a' })
})
