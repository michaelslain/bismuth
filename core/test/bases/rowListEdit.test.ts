import { describe, expect, test } from 'bun:test'
import { rewriteRowList } from '../../src/bases/rowListEdit'
import { parseRows } from '../../src/bases/rows'
import { deleteRow, patchRowWhere, reorderRow, upsertRow, upsertRows } from '../../src/bases/rowOps'

const META = { name: 'T', path: 'T.md' }
const HEAD = '---\ntype: base\nview: table # the look\n---\n'
const ROWS = [
    '',
    '# my shelf',
    '',
    '- isbn: 007 # the first one',
    '  price: 1.50',
    '  # why it is here',
    '  mask: 0x1F',
    "  title: 'One'",
    '  tags: [ a,  b ]',
    '',
    '# the middle',
    '- id: 12345678901234567890',
    '  title: Two # second',
    '  notes: |-',
    '    # not a comment',
    '    text',
    '  # under two',
    '- {id: 0x10, title: Three}',
    '- title: "Four"',
    '  id: 1e3',
    '# the end',
    '',
].join('\n')
const TEXT = HEAD + ROWS
const notes = (text: string) => parseRows(text.replace(HEAD, ''), META).map(r => r.note)
const swap = (from: string, to: string) => {
    expect(TEXT.split(from)).toHaveLength(2)
    return TEXT.replace(from, to)
}

describe('a row write on a markdown base', () => {
    test('changes the one value it names and no other byte', () => {
        const rows = notes(TEXT)
        expect(upsertRow(TEXT, META, 1, { ...rows[1], title: 'Deux' })).toBe(swap('title: Two #', 'title: Deux #'))
        expect(upsertRow(TEXT, META, 0, { ...rows[0], price: 2 })).toBe(swap('price: 1.50', 'price: 2'))
        expect(patchRowWhere(TEXT, META, 'title', 'Four', { title: 'Vier' })).toBe(swap('"Four"', 'Vier'))
        expect(upsertRows(TEXT, META, rows.map((note, index) => ({ index, note })))).toBe(TEXT)
    })

    test('a field added, removed, or given a longer value leaves the rest as it was', () => {
        const rows = notes(TEXT)
        expect(patchRowWhere(TEXT, META, 'title', 'Two', { done: true })).toBe(
            swap('  # under two\n', '  # under two\n  done: true\n'),
        )
        expect(patchRowWhere(TEXT, META, 'title', 'One', { isbn: null })).toBe(
            swap('- isbn: 007 # the first one\n  price', '- price'),
        )
        expect(patchRowWhere(TEXT, META, 'title', 'One', { mask: null })).toBe(swap('  mask: 0x1F\n', ''))
        expect(upsertRow(TEXT, META, 1, { ...rows[1], title: ['x', 'y'] })).toBe(
            swap('  title: Two # second\n', '  # second\n  title:\n    - x\n    - y\n'),
        )
        expect(upsertRow(TEXT, META, 1, { ...rows[1], notes: 'short' })).toBe(
            swap('notes: |-\n    # not a comment\n    text\n', 'notes: short\n'),
        )
    })

    test('an entry in braces keeps the spelling of the numbers nobody edited', () => {
        expect(patchRowWhere(TEXT, META, 'title', 'Three', { title: 'Drei' })).toBe(
            swap('- {id: 0x10, title: Three}\n', '- id: 0x10\n  title: Drei\n'),
        )
    })

    test('adding, deleting and moving rows keeps every other row and comment', () => {
        expect(upsertRow(TEXT, META, null, { title: 'New' })).toBe(swap('  id: 1e3\n', '  id: 1e3\n- title: New\n'))
        const without = deleteRow(TEXT, META, 1)
        expect(without).toBe(
            swap(TEXT.slice(TEXT.indexOf('- id: 123'), TEXT.indexOf('- {id')), ''),
        )
        expect(without).toContain('# the middle')
        const moved = reorderRow(TEXT, META, 1, 0)
        expect(moved.startsWith(`${HEAD}\n# my shelf\n\n\n# the middle\n- id: 12345678901234567890\n`)).toBe(true)
        expect(moved.split('\n').sort()).toEqual(TEXT.split('\n').sort())
        let none = TEXT
        for (let i = 0; i < 4; i++) none = deleteRow(none, META, 0)
        for (const c of ['# my shelf', '# the middle', '# the end']) expect(none).toContain(c)
        expect(notes(upsertRow(none, META, null, { a: 1 }))).toEqual([{ a: 1 }])
    })

    test('Windows line endings stay', () => {
        const crlf = TEXT.replace(/\n/g, '\r\n')
        const out = patchRowWhere(crlf, META, 'title', 'Two', { title: 'Deux', more: 'a\nb' })
        expect(out.replace(/\r\n/g, '')).not.toContain('\n')
        expect(out).toContain('- isbn: 007 # the first one\r\n  price: 1.50\r\n')
        expect(out).toContain('title: Deux # second\r\n')
    })

    test('an edit that would change another row through an anchor is refused in words', () => {
        const shared = `${HEAD}\n- id: 1\n  tags: &t [a, b]\n- id: 2\n  tags: *t\n`
        const write = () => patchRowWhere(shared, META, 'id', '1', { tags: ['c'] })
        expect(write).toThrow(/T\.md: this edit would change other rows/)
        expect(() => deleteRow(shared, META, 0)).toThrow(/no row was changed/)
        expect(patchRowWhere(shared, META, 'id', '1', { id: 3 })).toBe(shared.replace('id: 1', 'id: 3'))
    })

    test('a pipe table becomes a list whose numbers keep their spelling', () => {
        const table = `${HEAD}\n| isbn | price | title |\n| --- | --- | --- |\n| 007 | 1.50 | One |\n| 12345678901234567890 | .5 | Two |\n`
        expect(patchRowWhere(table, META, 'title', 'One', { price: 2 })).toBe(
            `${HEAD}\n- isbn: 007\n  price: 2\n  title: One\n- isbn: 12345678901234567890\n  price: .5\n  title: Two\n`,
        )
    })

    test('a list in brackets becomes one entry per line, spelling kept', () => {
        const flow = `${HEAD}\n[{id: 007, t: a}, {id: 0x1F, t: b}]\n`
        expect(patchRowWhere(flow, META, 't', 'b', { t: 'c' })).toBe(`${HEAD}\n- {id: 007, t: a}\n- id: 0x1F\n  t: c\n`)
        expect(upsertRow(`${HEAD}\n[]\n`, META, null, { a: 1 })).toBe(`${HEAD}\n- a: 1\n`)
    })

    test('an indented list, a dash on its own line and an empty entry are kept', () => {
        const body = '  # top\n  -\n    a: 01\n  -\n  - a: 02\n    b: x\n'
        expect(rewriteRowList(body, [{ note: { a: 1 }, from: 0 }, { note: { a: 2, b: 'y' }, from: 1 }, { note: { a: 3 } }])).toBe(
            '  # top\n  -\n    a: 01\n  -\n  - a: 02\n    b: y\n  - a: 3\n',
        )
    })
})

// `body` with row 0 (or a new one) changed, and what each row then holds
const after = (body: string, rows: { note: Record<string, unknown>; from?: number }[], mayRespell = false) => {
    const out = rewriteRowList(body, rows, undefined, { mayRespell })
    expect(parseRows(out, META).map(r => r.note)).toEqual(rows.map(r => r.note))
    return out
}

test('text that ends in blank lines does not take the blank lines around rows', () => {
    const two = '\n- id: 1\n  b: x\n\n- id: 2\n'
    expect(after(two, [{ note: { id: 1, b: 'a\nb\n\n' }, from: 0 }, { note: { id: 2 }, from: 1 }])).toBe(
        two.replace('b: x', 'b: "a\\nb\\n\\n"'),
    )
    after('\n- id: 1\n\n\n', [{ note: { id: 1 }, from: 0 }, { note: { b: 'a\n\n' } }])
    const kept = '\n- id: 1\n  b: |+\n    x\n\n  c: 2\n\n- id: 2\n\n- id: 3\n'
    const [one, second, third] = [{ id: 1, b: 'x\n\n' }, { id: 2 }, { id: 3 }]
    after(kept, [{ note: one, from: 0 }, { note: second, from: 1 }, { note: third, from: 2 }])
    const open = kept.replace('  c: 2\n\n', '')
    after(open, [{ note: one, from: 0 }, { note: third, from: 2 }])
    const noted = '- id: 1\n  n: |+\n    a\n  # c\n\n- id: 2\n\n- id: 3\n'
    expect(after(noted, [{ note: { id: 1, n: 'a\n' }, from: 0 }, { note: second, from: 1 }, { note: { id: 4 }, from: 2 }])).toBe(
        noted.replace('id: 3', 'id: 4'),
    )
    after(open, [{ note: second, from: 1 }, { note: one, from: 0 }, { note: third, from: 2 }])
})

test('a row in braces keeps nested spellings, and its comments move above it', () => {
    const body = '- {id: 1, refs: [12345678901234567890, 007], t: a} # hey\n- id: 2\n'
    const rows = parseRows(body, META).map((r, from) => ({ note: r.note, from }))
    rows[0].note = { ...rows[0].note, t: 'b' }
    expect(after(body, rows)).toBe('# hey\n- id: 1\n  refs: [12345678901234567890, 007]\n  t: b\n- id: 2\n')
    after('- {constructor: c, title: one}\n', [{ note: { title: 'one' }, from: 0 }])
    expect(after('&z [{a: 1}, # x\n {b: 2}]\n', [{ note: { b: 2 }, from: 1 }])).toBe('# x\n- {b: 2}\n')
})

test('a row with an anchor or a ? on its key keeps nested spellings', () => {
    const nested = '  ids:\n    - 007\n    # odd\n    - 12345678901234567890\n  m:\n    v: 1.50\n'
    for (const lead of ['- &a id: x\n', '- ? id\n  : x\n']) {
        const [old] = parseRows(lead + nested, META)
        expect(after(lead + nested, [{ note: { ...old.note, id: 'y' }, from: 0 }])).toBe(
            '- id: y\n' + nested,
        )
    }
})

test('a layout whose digits cannot be kept is refused', () => {
    for (const body of ['- &a id: x\n  k:\n    - 007\n # low\n    - 008\n', '- ? id\n  : x\n  ? k\n  : - 007\n    - 1.50\n']) {
        const [old] = parseRows(body, META)
        expect(() => rewriteRowList(body, [{ note: { ...old.note, id: 'y' }, from: 0 }])).toThrow(/no row was changed/)
    }
})

test('a caller that cannot be refused gets an anchor written out, other values and comments kept', () => {
    const body = '- id: a # one\n  category: &c Work\n- id: b\n  category: *c\n  ref: 007 # two\n'
    const rows = [{ note: { id: 'b', category: 'Work', ref: 7 }, from: 1 }]
    expect(() => rewriteRowList(body, rows)).toThrow(/YAML anchor/)
    expect(after(body, rows, true)).toBe('- id: b\n  category: Work\n  ref: 007 # two\n')
    const other = '- id: c\n  ids:\n    - 007\n    - 12345678901234567890\n  of: ["R&D", 0012345678901234567890]\n'
    const three = parseRows(body + other, META).map((r, from) => ({ note: r.note, from }))
    expect(after(body + other, three.slice(1), true)).toContain(other)
    after('[&a {id: 1}, {id: 2, ref: *a}]\n', [{ note: { id: 1 }, from: 0 }, { note: { id: 3, ref: { id: 1 } }, from: 1 }])
})

test('a row that holds itself is refused at once', () => {
    const keys = Array.from({ length: 400 }, (_, i) => `  k${i}: 1\n`).join('')
    const body = `- &a\n  "0": *a\n${keys}- title: two\n`
    const start = performance.now()
    expect(() => deleteRow(HEAD + body, META, 1)).toThrow(expect.objectContaining({ code: 'PARSE_ERROR' }))
    expect(performance.now() - start).toBeLessThan(2000)
})

test('any mix of edits on any layout keeps untouched rows byte for byte', () => {
    let seed = 7
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    const pick = <T>(list: T[]): T => list[rnd(list.length)]
    const VALUES = [
        '007', '1.50', '0x1F', '12345678901234567890', "'q # x'", 'plain # said', '"a\\nb"', '', 'null', '~', 'true',
        '|\n    lit # no\n\n    more', '|+\n    keep\n\n', '>-\n    fold\n    ed', '[1, 007] # list', '{a: 1.0, b: [2]}',
        '\n    - 01\n    # in\n    - two', '\n    k: 1.50\n    # end of k\n    l: x', '# only a comment', 'two\n    lines', '.nan', '-0',
        '\n  - 01\n  - at the same indent',
    ]
    const FRESH: unknown[] = [5, 'x', 'a # b', 'l1\nl2\n', ' pad ', ['a', { b: 1 }], { c: [] }, null, '', true, 'x'.repeat(200), '- a: 1', 'k: v', '007', undefined, 'a\nb\n\n', '\n\n', { k: ['z\n\n\n'] }]
    for (let round = 0; round < 400; round++) {
        const entries = Array.from({ length: 1 + rnd(5) }, () => {
            const fields = Array.from({ length: 1 + rnd(4) }, (_, k) => `${pick(['', '', '# above\n  '])}f${k}: ${pick(VALUES)}`)
            const lead = pick(['- ', '- ', '-\n  '])
            return lead + fields.join('\n  ').replace(/^# above\n {2}/, '') + pick(['\n', '\n', '\n  # under\n'])
        })
        const gaps = entries.map(() => pick(['', '', '\n', '# gap\n', '\n# gap\n\n']))
        const body = entries.map((e, i) => gaps[i] + e).join('') + pick(['', '\n', '# last\n'])
        const old = parseRows(body, META).map(r => r.note)
        expect(old).toHaveLength(entries.length)
        const rows: { note: Record<string, unknown>; from?: number }[] = old.map((note, from) => ({ note, from }))
        const touched = new Set<number>()
        for (let n = 1 + rnd(3); n > 0; n--) {
            const at = rnd(rows.length + 1)
            const row = rows[at]
            const does = rnd(4)
            if (!row || does === 0) rows.splice(at, 0, { note: { f0: pick(FRESH), n: round } })
            else if (does === 1) {
                rows.splice(at, 1)
            } else if (does === 2) rows.push(...rows.splice(at, 1))
            else {
                row.note = { ...row.note, [`f${rnd(5)}`]: pick(FRESH) }
                if (row.from !== undefined) touched.add(row.from)
            }
        }
        const out = rewriteRowList(body, rows)
        const left = rows.flatMap(r => (r.from !== undefined && !touched.has(r.from) ? [entries[r.from]] : []))
        for (const e of left) if (!out.includes(e)) throw new Error(`lost a row:\n${e}\n--- from\n${body}\n--- in\n${out}`)
        expect(out.split('# gap').length).toBe(body.split('# gap').length)
        expect(out.split('# last').length).toBe(body.split('# last').length)
    }
})
