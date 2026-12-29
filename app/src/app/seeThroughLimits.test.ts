import { describe, expect, it } from 'bun:test'
import { limitOf, stillUnsaid } from './seeThroughLimits'

describe('what transparent mode says a system cannot do', () => {
    it('says nothing when the window became what was asked', () => {
        expect(limitOf('blurred', 20, false)).toBeNull()
        expect(limitOf('sharp', 0, true)).toBeNull()
        expect(limitOf('sharp', 0, false)).toBeNull()
    })
    it('says the blur is the desktop\'s own on linux', () => {
        expect(limitOf('sharp', 20, true)).toContain('decides the blur')
        expect(limitOf('sharp', 20, false)).toContain('cannot blur')
    })
    it('says why a window stays solid', () => {
        expect(limitOf('solid', 20, true)).toContain('compositor')
        expect(limitOf('solid', 0, false)).toContain('stays solid')
    })
})

describe('when a limit is said', () => {
    it('is said on turning the mode on, not at launch', () => {
        expect(stillUnsaid(undefined, true, false)).toBe(false)
        expect(stillUnsaid(false, true, false)).toBe(true)
    })
    it('waits through other changes and is dropped with the mode', () => {
        expect(stillUnsaid(true, true, true)).toBe(true)
        expect(stillUnsaid(true, true, false)).toBe(false)
        expect(stillUnsaid(true, false, true)).toBe(false)
    })
})
