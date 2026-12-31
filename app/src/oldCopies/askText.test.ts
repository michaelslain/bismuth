import { expect, test } from 'bun:test'
import { amount, askedName, deleteLabel, outcome, span } from './askText'
import type { PlaceCopies } from '../../../core/src/oldCopies/types'

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).toISOString()
const history: PlaceCopies = { place: 'history', copies: 14, notes: 1, from: at(2026, 11, 3), to: at(2026, 12, 28) }
const now = new Date(2026, 11, 31)

test('dates are short, and one of another year says which', () => {
    expect(span(history, now)).toBe('3 nov to 28 dec')
    expect(span({ ...history, from: history.to }, now)).toBe('28 dec')
    expect(span({ ...history, from: at(2025, 11, 3) }, now)).toBe('nov 2025 to 28 dec')
    expect(span({ place: 'errors', copies: 1, notes: 1 }, now)).toBe('')
})

test('counts and names', () => {
    expect(amount(history)).toBe('14 versions')
    expect(amount({ ...history, place: 'errors', copies: 1 })).toBe('1 line')
    const one = { paths: ['a/Letter to Anna.md'], folder: false, total: 1, places: [history] }
    expect(askedName(one)).toBe('Letter to Anna')
    expect(askedName({ ...one, paths: ['a.md', 'b.md'] })).toBe('2 notes')
    expect(deleteLabel(one)).toBe('delete 1 copy')
    expect(deleteLabel({ ...one, total: 17 })).toBe('delete 17 copies')
})

test('says what goes for good and what stays', () => {
    const c = { paths: ['a.md'], folder: false, total: 1, places: [history] }
    expect(outcome(c)).toBe('Deleted copies are gone for good. The note stays.')
    expect(outcome({ ...c, folder: true })).toContain('The notes stay.')
    expect(outcome({ ...c, places: [{ ...history, stays: 'x' }] })).toBe('Deleted copies are gone for good. The note stays, and so does the vault history, which is your own git.')
})
