import { describe, expect, test } from 'bun:test'
import { isPlainTab, nextStop } from './focusStops'

describe('nextStop', () => {
    const stops = ['a', 'b', 'c']
    test('moves forward and wraps', () => {
        expect(nextStop(stops, 'a', false)).toBe('b')
        expect(nextStop(stops, 'c', false)).toBe('a')
    })
    test('moves back and wraps', () => {
        expect(nextStop(stops, 'b', true)).toBe('a')
        expect(nextStop(stops, 'a', true)).toBe('c')
    })
    test('current missing goes to first, or last when back', () => {
        expect(nextStop(stops, 'x', false)).toBe('a')
        expect(nextStop(stops, 'x', true)).toBe('c')
        expect(nextStop(stops, null, false)).toBe('a')
        expect(nextStop(stops, null, true)).toBe('c')
    })
    test('empty list is null', () => {
        expect(nextStop([], 'a', false)).toBeNull()
        expect(nextStop([], null, true)).toBeNull()
    })
    test('single stop stays put', () => {
        expect(nextStop(['a'], 'a', false)).toBe('a')
        expect(nextStop(['a'], 'a', true)).toBe('a')
    })
})

describe('isPlainTab', () => {
    const base = {
        key: 'Tab',
        keyCode: 9,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        defaultPrevented: false,
        isComposing: false,
    }
    test('plain Tab and Shift+Tab', () => {
        expect(isPlainTab(base)).toBe(true)
        expect(isPlainTab({ ...base, shiftKey: true } as typeof base)).toBe(true)
    })
    test('another key is not a tab', () => {
        expect(isPlainTab({ ...base, key: 'Enter' })).toBe(false)
    })
    test('each modifier disqualifies', () => {
        expect(isPlainTab({ ...base, ctrlKey: true })).toBe(false)
        expect(isPlainTab({ ...base, metaKey: true })).toBe(false)
        expect(isPlainTab({ ...base, altKey: true })).toBe(false)
    })
    test('defaultPrevented disqualifies', () => {
        expect(isPlainTab({ ...base, defaultPrevented: true })).toBe(false)
    })
    test('composing disqualifies', () => {
        expect(isPlainTab({ ...base, isComposing: true })).toBe(false)
    })
    test('keyCode 229 (IME composition end) disqualifies', () => {
        expect(isPlainTab({ ...base, keyCode: 229 })).toBe(false)
    })
})
