import { expect, test } from 'bun:test'
import { configQueryProblems, flatQueryProblems, isConfigBlock } from '../../src/bases/queryProblems'

const flat = (...lines: string[]) => flatQueryProblems(lines.join('\n'))

test('a flat block every key of which is read has no problems', () => {
    expect(flat('of: [[Books]]', 'view: bar', 'where: note.rating >= 4 && file.name != "a and b"', 'sort: rating desc, "read on"', 'limit: 5', 'max: 10', 'title: read', 'frame: true')).toEqual([])
    expect(flat('tasks: not done and due before tomorrow', 'from: [[Work]]', 'group: due')).toEqual([])
    expect(flat('tasks: not done')).toEqual([])
    expect(flat('of: [[Cal]]', 'days: 3', 'look: columns', 'only: exams')).toEqual([])
})

test('names a key nothing reads, on its own line', () => {
    expect(flat('of: [[Books]]', '', 'lat: date', 'just words')).toEqual([
        { line: 2, message: 'lat: is not read in a block, set it in the base' },
        { line: 3, message: '"just words" is not a key and a value, so it is skipped' },
    ])
    expect(flat('view: table')).toEqual([{ line: 0, message: 'has no of: or tasks:, so it draws no rows' }])
    expect(flat('of: [[Books]]', 'tasks: not done').map(p => p.message)).toEqual(['tasks: is not read beside of:'])
    expect(flat('of: [[Books]]', 'from: [[X]]').map(p => p.message)).toEqual(['from: is read only with tasks:'])
    expect(flat('of: [[Books]]', 'look: columns').map(p => p.message)).toEqual(['look: is read only with days:'])
})

test('names a value drawing would skip', () => {
    const one = (line: string) => flat('of: [[Books]]', line).map(p => p.message)
    expect(one('view: pie')[0]).toStartWith('view: pie is not a layout, use one of: table')
    expect(one('limit: many')).toEqual(['limit: many is not a number above 0'])
    expect(one('frame: maybe')).toEqual(['frame: maybe is not true or false'])
    expect(one('days: 90')).toEqual(['days: 90 is not a whole number from 1 to 31'])
})

test('a chart block names its own axes, and an unreadable aggregate or bin is said', () => {
    expect(flat('of: [[Books]]', 'view: bar', 'x: part', 'y: "pages read"', 'aggregate: avg', 'bin: week')).toEqual([])
    expect(flat('of: [[Books]]', 'aggregate: median', 'bin: year')).toEqual([
        { line: 1, message: 'aggregate: median is not one of: sum, avg, count, min, max' },
        { line: 2, message: 'bin: year is not one of: day, week, month' },
    ])
})

test('names a filter that is cut short or cannot be read', () => {
    const where = (expr: string) => flat('of: [[Books]]', `where: ${expr}`).map(p => p.message)
    expect(where('a > 1 and b < 2')).toEqual(['where: "and" ends the filter and what follows is dropped, write &&'])
    expect(where('a or b')).toEqual(['where: "or" ends the filter and what follows is dropped, write ||'])
    expect(where('pages = 1')).toEqual(['where: "=" compares nothing, write =='])
    expect(where('not done')).toEqual(['where: "not" is not read in a filter, write !'])
    expect(where('a > 1 foo')).toEqual(['where: "foo" is dropped: the filter ends before it'])
    expect(where('name == "x = y and z" && tags.map(t => t.a).contains("b") && /a=b/.test(c)')).toEqual([])
    expect(where('rating / 10 > 0.1 && url != "https://x.com/?q=1"')).toEqual([])
    expect(where('file.size / 1024 < 500 && !file.path.contains("a/b=1")')).toEqual([])
    expect(where('a &&')[0]).toStartWith('where: "a &&" cannot be read')
})

test('a whole base in a block: bad yaml and flat keys nothing reads', () => {
    expect(isConfigBlock('source: notes\nview: table')).toBe(true)
    expect(isConfigBlock('of: [[Books]]\nview: table')).toBe(false)
    expect(configQueryProblems('source: notes\nview: table')).toEqual([])
    // Beside a one-line source, `where` and `from` are read; inside an object source they are its own keys.
    expect(configQueryProblems('source: tasks\nfrom: "[[Work]]"\nwhere: "!note.resolved"')).toEqual([])
    expect(configQueryProblems('source:\n  kind: notes\nview: table\nwhere: a > 1')).toEqual([
        { line: 3, message: 'where: is not read in a block that holds a whole base' },
    ])
    expect(configQueryProblems('source: base\nref: "[[Log]]"\nwhere: a > 1').map(p => p.line)).toEqual([2])
    expect(configQueryProblems('source: notes where a > 1\nwhere: b > 1').map(p => p.line)).toEqual([1])
    for (const filters of ['5', '\n  and: a > 1', '\n  and:\n    - status: done', '\n  foo: bar', '\n  or: [null]'])
        expect(configQueryProblems(`source: notes\nfilters: ${filters}`)).toEqual([])
    expect(configQueryProblems('source: notes\ntitle: **Books**')[0]!.message).toStartWith('is not valid yaml')
    expect(configQueryProblems('view: table\nsource: nots')[0]!.message).toStartWith('source: is not one of')
    const cut = '"and" ends the filter and what follows is dropped, write &&'
    expect(configQueryProblems('source: notes where a > 1 and b < 2')).toEqual([{ line: 0, message: `source: ${cut}` }])
    expect(configQueryProblems('source: notes\nfilters:\n  and:\n    - a > 1\n    - b > 1 and c < 2')).toEqual([
        { line: 4, message: `filters: ${cut}` },
    ])
    const [bad] = configQueryProblems('source: notes\nview: "table')
    expect(bad!.message).toStartWith('is not valid yaml')
})
