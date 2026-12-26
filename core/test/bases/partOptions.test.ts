import { describe, expect, test } from 'bun:test'
import { flatPartLine, partOptionErrors, readPartOptions, unquoted } from '../../src/bases/partOptions'
import { parseBase, parseBaseFile } from '../../src/bases/parse'
import { parseQueryBlock } from '../../src/bases/queryBlock'
import { mergeQueryView } from '../../src/bases/queryView'

describe('readPartOptions', () => {
    test('reads YAML values and a flat block the same way', () => {
        const yaml = { title: 'Usage', toolbar: false, frame: true, max: 100, warn: 75, stop: 90, gauge: 'number' }
        const flat = 'title: "Usage"\ntoolbar: false\nframe: "true"\nmax: 100\nwarn: 75%\nstop: 90\ngauge: number'
        expect(parseQueryBlock(flat).part).toEqual(readPartOptions(yaml))
        expect(readPartOptions(yaml)).toEqual({
            title: 'Usage', toolbar: false, frame: true, max: 100, warn: 75, stop: 90, gauge: 'number',
        })
    })
    test('max is a number or a property', () => {
        expect(readPartOptions({ max: 'total' })).toEqual({ max: 'total' })
        expect(readPartOptions({ max: 0 })).toEqual({})
        expect(readPartOptions({ max: '-5' })).toEqual({})
    })
    test('what cannot be read is left out, not set to undefined', () => {
        expect(Object.keys(readPartOptions({ gauge: 'dial', tree: 'x', frame: 'maybe', title: '' }))).toEqual([])
    })
})

test('a flat query block lays its options over the base it draws', () => {
    const block = parseQueryBlock('of: [[Usage]]\nview: bar\nmax: total\ntitle: This week\ntoolbar: false')
    const view = mergeQueryView({ type: 'table', y: 'used', frame: true, title: 'Usage' }, block)
    expect(view).toMatchObject({ type: 'bar', y: 'used', max: 'total', title: 'This week', toolbar: false, frame: true })
})

test('a flat block\'s x, y, aggregate and bin win over the base\'s, each on its own', () => {
    const base = parseBaseFile('{"view":"bar","x":"topic","y":"hours","aggregate":"sum","bin":"day"}\n', { name: 'Log', path: 'Log.base.jsonl' }).config.view
    const all = parseQueryBlock('of: [[Log]]\nx: note.part\ny: "pages read"\naggregate: max\nbin: month')
    expect(mergeQueryView(base, all)).toMatchObject({ x: 'note.part', y: 'pages read', aggregate: 'max', bin: 'month' })
    const one = parseQueryBlock('of: [[Log]]\ny: learned')
    expect(mergeQueryView(base, one)).toMatchObject({ x: 'topic', y: 'learned', aggregate: 'sum', bin: 'day' })
})

test('a base\'s own chart keys parse as written, and validate says nothing of them', () => {
    const meta = { name: 'A', path: 'A.base.jsonl' }
    const own = { view: 'bar', x: ' padded ', y: '[[link]]', aggregate: ' sum ', bin: 'year' }
    const view = parseBaseFile(JSON.stringify(own) + '\n', meta).config.view
    expect(view).toMatchObject({ x: ' padded ', y: '[[link]]' })
    expect([view.aggregate, view.bin]).toEqual([undefined, undefined])
    const block = parseBase("source: notes\nview: bar\nx: ' padded '\naggregate: ' sum '").view
    expect([block.x, block.aggregate]).toEqual([' padded ', undefined])
    for (const type of ['table', 'bar'] as const)
        expect(partOptionErrors({ y: ['a', 'b'], x: 3, aggregate: 'median', bin: 'year' }, type)).toEqual([])
})

test('a block with no options leaves the base\'s own', () => {
    const block = parseQueryBlock('of: [[Usage]]')
    expect(block.part).toBeUndefined()
    expect(mergeQueryView({ type: 'bar', max: 100 }, block)).toMatchObject({ type: 'bar', max: 100 })
})

test('a base config carries the options and the tree layout', () => {
    expect(parseBase('view: tree\nparent: under\ntree: boxes\ndot: live').view).toMatchObject({
        type: 'tree', parent: 'under', tree: 'boxes', dot: 'live',
    })
})

test('each unreadable option is named with what it takes, for the layout that reads it', () => {
    const raw = { gauge: 'dial', max: 0, title: ['a file\'s own'], frame: 'oak', stop: 'red', tree: 'x' }
    expect(partOptionErrors(raw, 'bar')).toEqual([
        'max: 0 is not a number above 0, or a property',
        'stop: "red" is not a percentage of max',
        'gauge: "dial" is not one of: line, stacked, number',
    ])
    expect(partOptionErrors(raw, 'tree')).toEqual(['tree: "x" is not one of: lines, dots, boxes'])
    expect(partOptionErrors(raw, 'table')).toEqual([])
})

test('a base filed under another note does not name its tree\'s parent property by that', () => {
    for (const parent of ['[[Projects]]', ['[[Projects]]'], [['Projects']]]) {
        expect(readPartOptions({ parent })).toEqual({})
        if (parent[0] !== 'Projects') expect(partOptionErrors({ parent: JSON.stringify(parent).includes('[[') ? parent : '' }, 'tree')).toEqual([])
    }
})

test('only the pair of quotes around all of a flat value comes off', () => {
    expect(unquoted('"Read" vs "Unread"')).toBe('"Read" vs "Unread"')
    expect(unquoted('"a \\"b\\""')).toBe('a "b"')
    expect(unquoted("'it''s'")).toBe("it's")
    expect(readPartOptions({ title: '"kept"' })).toEqual({ title: '"kept"' })
})

test('a flat line reads back as the value it was written from', () => {
    for (const title of ['plain', '"Read" vs "Unread"', "'x'", '"x"', 'one\ntwo', '|-', 'a: b # c'])
        expect(parseQueryBlock(`of: [[A]]\n${flatPartLine('title', title)}`).part).toEqual({ title })
})

test('title, toolbar and frame are the block\'s alone: a base file\'s own are not options', () => {
    const own = { type: 'base', view: 'bar', title: 'My notes on usage', toolbar: false, frame: true, max: 100 }
    const meta = { name: 'Usage', path: 'Usage.md' }
    const md = `---\n${Object.entries(own).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`
    for (const text of [md, JSON.stringify(own) + '\n']) {
        const { view } = parseBaseFile(text, meta).config
        expect(view.max).toBe(100)
        for (const key of ['title', 'toolbar', 'frame']) expect(view).not.toHaveProperty(key)
        const block = parseQueryBlock('of: [[Usage]]\ntitle: This week')
        expect(mergeQueryView(view, block)).toMatchObject({ title: 'This week', max: 100 })
    }
    expect(parseBase('source: notes\ntitle: Notes\nframe: true').view).toMatchObject({ title: 'Notes', frame: true })
})

test('a calendar slice keeps its own look beside a title and a frame', () => {
    const q = parseQueryBlock('of: [[A]], [[B]]\ndays: 3\nlook: hours\ntitle: this week\nframe: true')
    expect(q).toMatchObject({ days: 3, look: 'hours', with: ['[[B]]'], part: { title: 'this week', frame: true } })
    expect(mergeQueryView({ type: 'calendar' }, q)).toMatchObject({ type: 'calendar', title: 'this week', frame: true })
})
