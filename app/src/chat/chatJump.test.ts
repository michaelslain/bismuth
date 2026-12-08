import { describe, expect, test } from 'bun:test'
import { easeFromCss, glideMs, glideTop } from './chatJump'

describe('glideMs', () => {
    test('reads the token as it computes, motion scale applied', () => {
        expect(glideMs('calc(260ms * 1)', false)).toBe(260)
        expect(glideMs('calc(260ms * 2)', false)).toBe(520)
        expect(glideMs('260ms', false)).toBe(260)
    })
    test('is instant under reduced motion, a zero motion scale, or an unreadable value', () => {
        expect(glideMs('0.26s', true)).toBe(0)
        expect(glideMs('calc(260ms * 0)', false)).toBe(0)
        expect(glideMs('', false)).toBe(0)
    })
})

describe('easeFromCss', () => {
    test('a cubic-bezier starts at 0, ends at 1 and moves forward', () => {
        const e = easeFromCss('cubic-bezier(0.22, 1, 0.36, 1)')
        expect(e(0)).toBe(0)
        expect(e(1)).toBe(1)
        expect(e(0.25)).toBeGreaterThan(0.25)
        expect(e(0.5)).toBeGreaterThan(e(0.25))
    })
    test('anything unreadable still eases from 0 to 1', () => {
        const e = easeFromCss('steps(4)')
        expect(e(0)).toBe(0)
        expect(e(1)).toBe(1)
    })
})

describe('glideTop', () => {
    const linear = (t: number) => t
    test('moves part of the way mid-glide', () => {
        expect(glideTop(0, 1000, 130, 260, linear)).toEqual({
            top: 500,
            done: false,
        })
    })
    test('lands on the live bottom when time is up', () => {
        expect(glideTop(0, 1200, 300, 260, linear)).toEqual({
            top: 1200,
            done: true,
        })
    })
    test('a zero duration is an instant jump', () => {
        expect(glideTop(0, 1000, 0, 0, linear)).toEqual({
            top: 1000,
            done: true,
        })
    })
})
