import { expect, test } from 'bun:test'
import { startBefore } from './chatTranscriptWindow'
import type { TurnItem } from './chatTranscriptLogic'

const user: TurnItem = { role: 'user', text: 'hi' }
const reply = (parts: number): TurnItem => ({
    role: 'assistant',
    parts: Array.from({ length: parts }, () => ({ kind: 'text' as const, text: 'x' })),
    footer: null,
})

test('starts at the first turn when there is less than asked for', () => {
    expect(startBefore([user, reply(2)], 2, 80)).toBe(0)
    expect(startBefore([], 0, 80)).toBe(0)
})

test('counts the pieces of a reply, so a few long replies are enough', () => {
    const items = [user, reply(50), user, reply(50), user, reply(50)]
    expect(startBefore(items, 6, 80)).toBe(3)
})

test('one reply longer than asked for is drawn whole', () => {
    expect(startBefore([user, reply(500)], 2, 80)).toBe(1)
})

test('counts back from the turn given, and always moves', () => {
    const items = Array.from({ length: 300 }, () => user)
    expect(startBefore(items, 220, 80)).toBe(140)
    expect(startBefore(items, 1, 80)).toBe(0)
    expect(startBefore(items, 999, 80)).toBe(220)
})
