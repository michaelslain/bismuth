import { test, expect } from 'bun:test'
import { namesValue, parseQueryBlock } from '../../src/bases/queryBlock'

// New grammar: a view references a base (`of:`) or runs a task query (`tasks:`),
// optionally scoped (`from:`). `from: notes` was removed — iterating notes is a
// base's job, so a block with neither of:/tasks: has no source.

test("of: [[X]] => base source (follows the base's own source)", () => {
    const vb = parseQueryBlock(
        'of: [[Calendar]]\nas: list\nwhere: date == today',
    )
    expect(vb.source).toEqual({ kind: 'base', ref: '[[Calendar]]' })
    expect(vb.as).toBe('list')
    expect(vb.where).toBe('date == today')
})

test('tasks: <dsl> => tasks source with where', () => {
    const vb = parseQueryBlock('tasks: not done\nas: list')
    expect(vb.source).toEqual({ kind: 'tasks', where: 'not done' })
    expect(vb.as).toBe('list')
})

test('tasks: + from: [[Base]] => scoped task query', () => {
    const vb = parseQueryBlock(
        'tasks: not done\nfrom: [[Keep]]\nas: kanban\ngroup: status',
    )
    expect(vb.source).toEqual({
        kind: 'tasks',
        where: 'not done',
        from: '[[Keep]]',
    })
    expect(vb.as).toBe('kanban')
    expect(vb.group).toBe('status')
})

test('bare tasks: (no dsl) => all tasks, defaults to a checkbox list', () => {
    const vb = parseQueryBlock('tasks:')
    expect(vb.source).toEqual({ kind: 'tasks' })
    expect(vb.as).toBe('list')
})

test('neither of: nor tasks: => no source (empty state)', () => {
    const vb = parseQueryBlock('as: cards')
    expect(vb.source).toBeUndefined()
})

test('from: alone (no tasks:) is not a source', () => {
    const vb = parseQueryBlock('from: [[Keep]]\nas: table')
    expect(vb.source).toBeUndefined()
})

test('dropped: from: notes no longer iterates the vault', () => {
    const vb = parseQueryBlock('from: notes where status == "done"\nas: table')
    expect(vb.source).toBeUndefined()
})

test('unknown view falls back: table for a base/notes query, list for tasks', () => {
    expect(parseQueryBlock('of: [[X]]\nview: bogus').as).toBe('table')
    expect(parseQueryBlock('tasks:\nview: bogus').as).toBe('list')
})

test('sort: populates the sort spec', () => {
    const q = parseQueryBlock('tasks:\nsort: note.due')
    expect(q.sort).toEqual([{ property: 'note.due', direction: 'ASC' }])
})

test('a trailing desc reverses it', () => {
    expect(parseQueryBlock('tasks:\nsort: note.due desc').sort).toEqual([
        { property: 'note.due', direction: 'DESC' },
    ])
})

test('where is carried through untouched', () => {
    expect(parseQueryBlock('tasks:\nwhere: !note.resolved').where).toBe('!note.resolved')
})

test('reverse is accepted as an alternate direction word', () => {
    expect(parseQueryBlock('tasks:\nsort: note.due reverse').sort).toEqual([
        { property: 'note.due', direction: 'DESC' },
    ])
})

test('multiple comma-separated sort keys, applied in order', () => {
    expect(parseQueryBlock('tasks:\nsort: note.due desc, note.priority').sort).toEqual([
        { property: 'note.due', direction: 'DESC' },
        { property: 'note.priority', direction: 'ASC' },
    ])
})

test('a lone direction word is not a property and is dropped, not kept as one', () => {
    expect(parseQueryBlock('tasks:\nsort: desc').sort).toBeUndefined()
    expect(parseQueryBlock('tasks:\nsort: reverse').sort).toBeUndefined()
})

test('a doubled direction word is malformed and dropped, not swallowed into the property', () => {
    expect(parseQueryBlock('tasks:\nsort: note.due desc reverse').sort).toBeUndefined()
})

test('a malformed key in one comma-separated slot does not poison the others', () => {
    expect(
        parseQueryBlock('tasks:\nsort: desc, note.due').sort,
    ).toEqual([{ property: 'note.due', direction: 'ASC' }])
})

test('layoutGiven is set only when the block writes a valid view', () => {
    expect(parseQueryBlock('of: [[x]]').layoutGiven).toBeUndefined()
    expect(parseQueryBlock('of: [[x]]\nview: heatmap').layoutGiven).toBe(true)
    expect(parseQueryBlock('of: [[x]]\nas: list').layoutGiven).toBe(true)
    expect(parseQueryBlock('of: [[x]]\nview: bogus').layoutGiven).toBeUndefined()
})

test('a quoted sort key holds a property name with spaces or commas', () => {
    expect(parseQueryBlock('tasks:\nsort: "date read" desc, "a, b", due').sort).toEqual([
        { property: 'date read', direction: 'DESC' },
        { property: 'a, b', direction: 'ASC' },
        { property: 'due', direction: 'ASC' },
    ])
})

test('days: makes a slice, and only: names its areas', () => {
    expect(parseQueryBlock('of: [[Calendar]]\ndays: 3\nonly: school, Side Work')).toMatchObject({
        days: 3,
        only: ['school', 'Side Work'],
    })
    expect(parseQueryBlock('of: [[Calendar]]\ndays: 7')).not.toHaveProperty('only')
})

test('a days: that is not 1 to 31 whole days is no slice', () => {
    for (const days of ['', '0', '-2', '2.5', '32', 'three'])
        expect(parseQueryBlock(`of: [[Calendar]]\ndays: ${days}\nonly: school`)).not.toHaveProperty('days')
})

test('a slice draws several calendars, and look: picks how', () => {
    expect(parseQueryBlock('of: [[Calendar]], [[Home, sweet home]]\ndays: 3\nlook: Hours')).toMatchObject({
        source: { kind: 'base', ref: '[[Calendar]]' },
        with: ['[[Home, sweet home]]'],
        look: 'hours',
    })
    const plain = parseQueryBlock('of: [[Calendar]]\ndays: 3\nlook: sideways')
    expect(plain).not.toHaveProperty('look')
    expect(plain).not.toHaveProperty('with')
})

test('without days: a list of bases stays one ref, as written', () => {
    const vb = parseQueryBlock('of: [[A]], [[B]]\nlook: hours')
    expect(vb.source).toEqual({ kind: 'base', ref: '[[A]], [[B]]' })
    expect(vb).not.toHaveProperty('with')
    expect(vb).not.toHaveProperty('look')
})

test('only: keeps a name with a comma whole, in quotes', () => {
    const names = ['Math, week 3', 'say "hi"', 'gym']
    expect(parseQueryBlock(`of: [[C]]\ndays: 3\nonly: ${namesValue(names)}`).only).toEqual(names)
})
