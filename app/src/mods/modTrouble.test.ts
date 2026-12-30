import { describe, expect, test } from 'bun:test'
import { troubleDetail, troubleShort } from './modTrouble'

const now = new Date(2026, 11, 7, 18, 0)
const at = new Date(2026, 11, 7, 14, 2).toISOString()

describe('troubleShort', () => {
    test('says nothing for a mod that is on or off', () => {
        expect(troubleShort({ state: 'on', problems: [], lastFault: null })).toBeNull()
        expect(troubleShort({ state: 'off', problems: [], lastFault: null })).toBeNull()
    })
    test('gives the reason core has for a mod it tells as off', () => {
        const m = { state: 'off', problems: [], lastFault: null, reason: 'asks to read notes' } as const
        expect(troubleShort({ ...m, problems: [] })).toBe('asks to read notes')
        expect(troubleDetail({ ...m, problems: [] }, now)).toBe('asks to read notes')
    })
    test('counts the manifest problems of an invalid mod', () => {
        const p = { path: 'entry', message: 'missing' }
        expect(troubleShort({ state: 'invalid', problems: [p], lastFault: null })).toBe('1 problem in mod.json')
        expect(troubleShort({ state: 'invalid', problems: [p, p], lastFault: null })).toBe('2 problems in mod.json')
    })
    test('names how a crashed mod failed', () => {
        const threw = { kind: 'threw' as const, message: 'boom', during: 'start', at }
        expect(troubleShort({ state: 'crashed', problems: [], lastFault: threw })).toBe('threw an error')
        expect(troubleShort({ state: 'crashed', problems: [], lastFault: { ...threw, kind: 'hung' } })).toBe(
            'stopped answering',
        )
    })
})

describe('troubleDetail', () => {
    test('lists every manifest problem, one per line', () => {
        const problems = [
            { path: 'entry', message: 'main.js is not in the mod folder' },
            { path: 'name', message: 'must not be empty' },
        ]
        expect(troubleDetail({ state: 'invalid', problems, lastFault: null }, now)).toBe(
            'entry: main.js is not in the mod folder\nname: must not be empty',
        )
    })
    test('says when and how a crashed mod was switched off', () => {
        const f = { kind: 'threw' as const, message: 'boom', during: 'render of widget today', at }
        expect(troubleDetail({ state: 'crashed', problems: [], lastFault: f }, now)).toBe(
            'switched off at 14:02: it threw during render of widget today: boom',
        )
        expect(troubleDetail({ state: 'crashed', problems: [], lastFault: { ...f, kind: 'hung' } }, now)).toBe(
            'switched off at 14:02: it stopped answering during render of widget today',
        )
    })
    test('says nothing for a mod that is on', () => {
        expect(troubleDetail({ state: 'on', problems: [], lastFault: null }, now)).toBeNull()
    })
})
