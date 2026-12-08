import { expect, test } from 'bun:test'
import { faultTime } from './modTime'

const now = new Date(2026, 11, 7, 18, 30)

test('today is HH:MM', () => {
    expect(faultTime(new Date(2026, 11, 7, 14, 2).toISOString(), now)).toBe('14:02')
})

test('another day carries the date', () => {
    expect(faultTime(new Date(2026, 11, 6, 9, 5).toISOString(), now)).toBe('2026-12-06 09:05')
})

test('the same clock time a year ago is not today', () => {
    expect(faultTime(new Date(2025, 11, 7, 14, 2).toISOString(), now)).toBe('2025-12-07 14:02')
})
