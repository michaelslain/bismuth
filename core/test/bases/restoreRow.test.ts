import { describe, expect, test } from 'bun:test'
import { parseBaseFile } from '../../src/bases/parse'
import { insertRow, patchRowWhere, takeRow } from '../../src/bases/rowOps'

// A deleted row is put back while other writers may have changed the list it was in.
type Note = Record<string, unknown>
const META = { name: 'T', path: 'T.md' }
const [A, B, C, X, Y] = ['A', 'B', 'C', 'X', 'Y'].map((title, id) => ({ id, title }))

const jsonl = (...rows: Note[]) => ['{"type":"base","view":"table"}', ...rows.map(r => JSON.stringify(r)), ''].join('\n')
const yaml = (...rows: Note[]) =>
    `---\ntype: base\nview: table\n---\n\n${rows.map(r => `- id: ${r.id}\n  title: ${r.title}\n`).join('')}`
const table = (...rows: Note[]) =>
    `---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n${rows.map(r => `| ${r.id} | ${r.title} |\n`).join('')}`
const notes = (text: string) => parseBaseFile(text, META).rows.map(r => r.note)

for (const [form, file] of Object.entries({ jsonl, yaml, table })) {
    describe(`undo of a deleted row, ${form}`, () => {
        const back = (index: number, was: Note, now: Note[]) => {
            const { place } = takeRow(file(A, B, C), META, index, was)
            return notes(insertRow(file(...now), META, was, place))
        }

        test('puts it back where it stood', () => {
            expect(back(0, A, [B, C])).toEqual([A, B, C])
            expect(back(1, B, [A, C])).toEqual([A, B, C])
            expect(back(2, C, [A, B])).toEqual([A, B, C])
        })

        test('follows its neighbours when rows were added, moved or removed meanwhile', () => {
            expect(back(1, B, [X, Y, A, C])).toEqual([X, Y, A, B, C])
            expect(back(1, B, [A, C, X])).toEqual([A, B, C, X])
            expect(back(2, C, [A, B, X])).toEqual([A, B, C, X])
            expect(back(0, A, [X, B, C])).toEqual([X, A, B, C])
            expect(back(1, B, [C])).toEqual([B, C])
            expect(back(1, B, [A])).toEqual([A, B])
        })

        test('goes to its old place when a neighbour was changed, and to the end of a shorter list', () => {
            expect(back(1, B, [{ ...A, title: 'A2' }, C])).toEqual([{ ...A, title: 'A2' }, B, C])
            expect(back(2, C, [X])).toEqual([X, C])
        })

        test('loses no row another writer added', () => {
            for (const now of [[X, A, C, Y], [X], [C, A], [A, X, C], []]) {
                const rows = back(1, B, now)
                expect(rows).toContainEqual(B)
                expect(rows.filter(r => r.title !== 'B')).toEqual(now)
            }
        })
    })
}

test('the place is where the row that reads so stood, not where the caller took it for', () => {
    expect(takeRow(jsonl(X, A, B, C), META, 1, B).place.index).toBe(2)
})

test('of two neighbours that read alike, the one at its old place is meant', () => {
    const { place, text } = takeRow(jsonl(A, B, A), META, 1, B)
    expect(notes(insertRow(text, META, B, place))).toEqual([A, B, A])
})

test('a place past either end of the list still adds the row', () => {
    expect(notes(insertRow(jsonl(A), META, B, { index: 99 }))).toEqual([A, B])
    expect(notes(insertRow(jsonl(A), META, B, { index: -5 }))).toEqual([B, A])
    expect(notes(insertRow(jsonl(), META, B, { index: 0 }))).toEqual([B])
})

test('between two that read alike and moved, the pair the row stood between is meant', () => {
    const D = { id: 7, title: 'D' }
    const { place } = takeRow(jsonl(D, D, B, C), META, 2, B)
    expect(notes(insertRow(jsonl(X, D, D, C), META, B, place))).toEqual([X, D, D, B, C])
    // C has changed: under one of the two, the nearest to where it stood
    expect(notes(insertRow(jsonl(X, D, D, Y), META, B, place))).toEqual([X, D, B, D, Y])
})

test('a line that does not parse is kept by both halves of the undo', () => {
    const broken = '{"id": oops'
    const text = jsonl(A, B).replace('{"id":1', `${broken}\n{"id":1`)
    const gone = takeRow(text, META, 1, B)
    expect(gone.text).toContain(broken)
    const back = insertRow(gone.text, META, B, gone.place)
    expect(back).toContain(broken)
    expect(notes(back)).toEqual([A, B])
})

test('a markdown list with an entry that is no row is refused, by both halves of the undo', () => {
    const text = `${yaml(A)}- just words\n`
    const refusal = expect.objectContaining({ code: 'PARSE_ERROR' })
    expect(() => takeRow(text, META, 0, A)).toThrow(refusal)
    expect(() => insertRow(text, META, B, { index: 0 })).toThrow(refusal)
})

describe('a row found by a number too large for JavaScript', () => {
    const files = {
        jsonl: '{"type":"base"}\n{"id":9007199254740992,"t":"even"}\n{"id":9007199254740993,"t":"odd"}\n',
        yaml: '---\ntype: base\n---\n\n- id: 9007199254740992\n  t: even\n- id: 9007199254740993\n  t: odd\n',
        table: '---\ntype: base\n---\n\n| id | t |\n| --- | --- |\n| 9007199254740992 | even |\n| 9007199254740993 | odd |\n',
    }
    for (const [form, text] of Object.entries(files))
        test(`all its digits count, ${form}`, () => {
            const out = patchRowWhere(text, META, 'id', '9007199254740993', { t: 'mine' })
            expect(notes(out).map(n => n.t)).toEqual(['even', 'mine'])
            expect(out).toContain('9007199254740993')
            // what a list prints for both of them names neither
            expect(() => patchRowWhere(text, META, 'id', '9007199254740992', { t: 'mine' })).toThrow('2 rows have id')
            expect(() => patchRowWhere(text, META, 'id', '9007199254740994', { t: 'mine' })).toThrow(/no row/i)
        })

    test('the rounded number a list prints still finds the only row it can mean', () => {
        const text = '{"type":"base"}\n{"id":9007199254740993,"t":"odd"}\u00a0\n'
        for (const id of ['9007199254740992', '9007199254740993'])
            expect(notes(patchRowWhere(text, META, 'id', id, { t: 'mine' })).map(n => n.t)).toEqual(['mine'])
    })

    test('text that is no number is refused at once, however long', () => {
        const start = performance.now()
        for (const id of [`${'9'.repeat(200_000)}x`, `${'9'.repeat(200_000)}e`, '0xzz', '9007199254740993_1'])
            expect(() => patchRowWhere(files.jsonl, META, 'id', id, { t: 'mine' })).toThrow('no row has')
        expect(performance.now() - start).toBeLessThan(1000)
    })
})

describe('undo of a deleted row with a number too large for JavaScript', () => {
    const files = {
        jsonl: '{"type":"base"}\n{"id":1,"t":"a"}\n{"id":9007199254740993,"t":"b","n":{"ids":[12345678901234567891]}}\n',
        yaml: '---\ntype: base\n---\n\n- id: 1\n  t: a\n- id: 9007199254740993\n  t: b\n  n:\n    ids:\n      - 12345678901234567891\n',
        table: '---\ntype: base\n---\n\n| id | t |\n| --- | --- |\n| 1 | a |\n| 9007199254740993 | b |\n',
    }
    // what a window has: the row and its place as JSON it parsed
    const overJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
    for (const [form, text] of Object.entries(files))
        test(`every digit is written back, ${form}`, () => {
            const was = overJson(notes(text)[1])
            const gone = takeRow(text, META, 1, was)
            const back = insertRow(gone.text, META, was, overJson(gone.place))
            if (form !== 'table') expect(back).toBe(text)
            for (const digits of text.match(/\d{16,}/g)!) expect(back).toContain(digits)
            expect(notes(back)).toEqual(notes(text))
        })

    test('the row the caller names is written when the place holds another', () => {
        const { place } = takeRow(files.jsonl, META, 1)
        for (const row of [place.row, 'no json', 'null'])
            expect(notes(insertRow(jsonl(A), META, B, { ...place, row }))).toEqual([A, B])
    })

    test('a row without one has no copy in its place', () => {
        expect(takeRow(files.jsonl, META, 0).place).toEqual({ index: 0, above: [null], below: [expect.any(String)] })
    })
})
