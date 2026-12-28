import { expect, test } from 'bun:test'
import { chatHolds } from './chatHolds'

type Chat = Parameters<typeof chatHolds>[0]
const chat = (over: Record<string, unknown> = {}): Chat =>
    ({
        streaming: () => false,
        subagents: () => [],
        backgroundWork: () => 0,
        draft: () => '',
        attachments: () => [],
        isPrivate: () => false,
        transcript: [{}],
        ...over,
    }) as unknown as Chat

test('a finished chat that can be resumed holds nothing', () => {
    expect(chatHolds(chat(), true)).toBe(false)
    expect(chatHolds(chat({ transcript: [] }), false)).toBe(false)
})

test('a chat at work, with something unsent, private or not remembered holds its tab', () => {
    expect(chatHolds(chat({ streaming: () => true }), true)).toBe(true)
    expect(chatHolds(chat({ subagents: () => [{}] }), true)).toBe(true)
    expect(chatHolds(chat({ backgroundWork: () => 1 }), true)).toBe(true)
    expect(chatHolds(chat({ transcript: [{ role: 'user', queued: true }] }), true)).toBe(true)
    expect(chatHolds(chat({ transcript: [{ role: 'user', queued: false }] }), true)).toBe(false)
    expect(chatHolds(chat({ draft: () => 'half a thought' }), true)).toBe(true)
    expect(chatHolds(chat({ attachments: () => [{}] }), true)).toBe(true)
    expect(chatHolds(chat({ isPrivate: () => true }), true)).toBe(true)
    expect(chatHolds(chat(), false)).toBe(true)
})
