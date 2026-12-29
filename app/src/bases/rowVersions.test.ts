import { expect, test } from 'bun:test'
import { forgetRow, onRowNow, rowLanded, rowNow, rowsAsked } from './rowVersions'

const S = { a: 1, b: 1 }
let n = 0
const fresh = () => `v${n++}.md`

test('an edit of a row nothing is remembered of goes out as it is', () => {
    expect(onRowNow(fresh(), { index: 0, note: { a: 2 }, was: S })).toEqual({ index: 0, note: { a: 2 }, was: S })
})

test('an edit made from an old list adds to what the row reads by now', () => {
    const f = fresh()
    rowLanded(f, 0, S, { a: 2, b: 1, c: 1 })
    expect(onRowNow(f, { index: 0, note: { a: 1, b: 2 }, was: S })).toEqual({
        index: 0,
        note: { a: 2, b: 2, c: 1 },
        was: { a: 2, b: 1, c: 1 },
    })
    expect(onRowNow(f, { index: 0, note: { b: 1 }, was: S }).note).toEqual({ b: 1, c: 1 }) // `a` taken out
})

test('what a caller wrote leads to the row too, also when more was in it', () => {
    const f = fresh()
    rowLanded(f, 0, S, { a: 2, b: 3 }, { a: 2, b: 1 })
    expect(rowNow(f, 0, { a: 2, b: 1 })).toEqual({ a: 2, b: 3 })
})

test('a row put back to what it was shown as is put back whole, or in the fields the edit names', () => {
    const f = fresh()
    const now = { a: 2, b: 2, done: 'today' }
    rowLanded(f, 0, S, now)
    expect(onRowNow(f, { index: 0, note: S, was: S })).toEqual({ index: 0, note: S, was: now })
    expect(onRowNow(f, { index: 0, note: { ...S, o: 1 }, was: S, sets: ['a', 'done'] }).note).toEqual({ a: 1, b: 2, o: 1 })
    expect(onRowNow(f, { index: 0, note: S, was: S, sets: [] }).note).toEqual(now)
})

test('a row is remembered until rows asked for after its write are here', () => {
    const f = fresh()
    const early = rowsAsked()
    rowLanded(f, 0, S, { a: 2 })
    early()
    expect(rowNow(f, 0, S)).toEqual({ a: 2 })
    rowsAsked('another.md')()
    expect(rowNow(f, 0, S)).toEqual({ a: 2 })
    rowsAsked(f)()
    expect(rowNow(f, 0, S)).toEqual(S)
})

test('a row is forgotten in every version of it, and no other row is', () => {
    const f = fresh()
    rowLanded(f, 0, S, { a: 2 })
    rowLanded(f, 0, { a: 2 }, { a: 3 })
    rowLanded(f, 1, S, { a: 9 })
    expect(rowNow(f, 0, S)).toEqual({ a: 3 })
    forgetRow(f, 0, S)
    expect(rowNow(f, 0, { a: 2 })).toEqual({ a: 2 })
    expect(rowNow(f, 1, S)).toEqual({ a: 9 })
})

test('a done field the write does not name gets no date', () => {
    const f = fresh()
    const shown = { status: 'done', done: '2026-01-01' }
    rowLanded(f, 0, shown, { status: 'todo' })
    expect(onRowNow(f, { index: 0, note: shown, was: shown, sets: ['status'] }).note).toEqual({ status: 'done' })
})
