import { describe, expect, test } from 'bun:test'
import { AppError } from '../../src/error'
import { parseBaseFile } from '../../src/bases/parse'
import { deleteRow, findRow, reorderRow, upsertRow, upsertRows } from '../../src/bases/rowOps'

// A caller's index comes from a list of rows it read earlier. The file here is newer than that list: another
// writer put NEW on top, so every row stands one place further down than the caller believes.
type Note = Record<string, unknown>
const META = { name: 'T', path: 'T.md' }
const A = { id: 1, title: 'A' }
const B = { id: 2, title: 'B' }
const C = { id: 3, title: 'C' }
const NEW = { id: 9, title: 'new' }

const jsonl = (...rows: Note[]) =>
    ['{"type":"base","view":"table"}', ...rows.map(r => JSON.stringify(r)), ''].join('\n')
const yaml = (...rows: Note[]) =>
    `---\ntype: base\nview: table\n---\n\n${rows.map(r => `- id: ${r.id}\n  title: ${r.title}\n`).join('')}`
const table = (...rows: Note[]) =>
    `---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n${rows.map(r => `| ${r.id} | ${r.title} |\n`).join('')}`
const notes = (text: string) => parseBaseFile(text, META).rows.map(r => r.note)

function refused(write: () => unknown): void {
    let err: unknown
    try {
        write()
    } catch (e) {
        err = e
    }
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('ECONFLICT')
    expect((err as AppError).statusCode).toBe(409)
}

for (const [form, file] of Object.entries({ jsonl, yaml, table })) {
    describe(`a row write from an older list, ${form}`, () => {
        const now = file(NEW, A, B, C)

        test('goes to the row that was read, not to the one at its old place', () => {
            const edited = { ...B, title: 'B2' }
            expect(notes(upsertRow(now, META, 1, edited, B))).toEqual([NEW, A, edited, C])
            expect(notes(deleteRow(now, META, 1, B))).toEqual([NEW, A, C])
            expect(notes(reorderRow(now, META, 1, 0, B))).toEqual([NEW, B, A, C])
            expect(
                notes(
                    upsertRows(now, META, [
                        { index: 0, note: { ...A, order: 0 }, was: A },
                        { index: 1, note: { ...B, order: 1 }, was: B },
                        { index: null, note: { id: 4, title: 'D' } },
                    ]),
                ),
            ).toEqual([NEW, { ...A, order: 0 }, { ...B, order: 1 }, C, { id: 4, title: 'D' }])
        })

        test('is refused when the row was changed or deleted since', () => {
            const changed = file(A, { ...B, title: 'theirs' }, C)
            const gone = file(A, C)
            for (const text of [changed, gone]) {
                refused(() => upsertRow(text, META, 1, { ...B, title: 'mine' }, B))
                refused(() => deleteRow(text, META, 1, B))
                refused(() => reorderRow(text, META, 1, 0, B))
                // nothing of the batch is written, the row that is still there included
                refused(() =>
                    upsertRows(text, META, [
                        { index: 0, note: { ...A, order: 0 }, was: A },
                        { index: 1, note: { ...B, order: 1 }, was: B },
                    ]),
                )
            }
        })

        test('finds its row past the end of a list that got shorter', () => {
            expect(notes(deleteRow(file(B, C), META, 2, C))).toEqual([B])
        })
    })
}

test('of two rows that read alike, the one at the index is meant', () => {
    expect(findRow(parseBaseFile(jsonl(A, B, A), META).rows, 2, A)).toBe(2)
})

test('two rows that read alike, neither at the index, are not guessed between', () => {
    refused(() => deleteRow(jsonl(NEW, A, A), META, 0, A))
})

test('a move takes its target along when the rows shifted', () => {
    const now = jsonl(NEW, A, B, C)
    expect(notes(reorderRow(now, META, 0, 1, A))).toEqual([NEW, B, A, C])
    expect(notes(reorderRow(now, META, 0, 2, A))).toEqual([NEW, B, C, A])
    expect(notes(reorderRow(jsonl(B, C), META, 2, 0, C))).toEqual([C, B])
})

test('without was, the row at the index is written', () => {
    expect(notes(deleteRow(jsonl(NEW, A, B), META, 1))).toEqual([NEW, B])
})

test('a batch leaves out the rows it would write back unchanged', () => {
    // B was changed by another writer. The batch only restates it, so that change stays and stops nothing.
    const theirs = { ...B, title: 'theirs' }
    const text = jsonl(A, theirs)
    expect(
        notes(
            upsertRows(text, META, [
                { index: 0, note: { ...A, order: 0 }, was: A },
                { index: 1, note: B, was: B },
            ]),
        ),
    ).toEqual([{ ...A, order: 0 }, theirs])
    expect(upsertRows(text, META, [{ index: 1, note: B, was: B }])).toBe(text)
})

test('a batch whose two rows are one by now is refused', () => {
    // The list held A twice; one copy was deleted since.
    refused(() =>
        upsertRows(jsonl(B, A), META, [
            { index: 1, note: { ...A, order: 0 }, was: A },
            { index: 2, note: { ...A, order: 1 }, was: A },
        ]),
    )
})
