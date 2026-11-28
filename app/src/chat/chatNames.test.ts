import { test, expect, beforeEach } from 'bun:test'
import { chatName, setChatName } from './chatNames'

/** Minimal in-memory Storage stub (Bun test env has no localStorage). */
let map = new Map<string, string>()
beforeEach(() => {
    map = new Map()
    ;(globalThis as any).localStorage = {
        getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
        setItem: (k: string, v: string) => void map.set(k, String(v)),
        removeItem: (k: string) => void map.delete(k),
    }
})

test('a chat keeps the name it was given, trimmed, and persists it', () => {
    const id = `chat-${crypto.randomUUID()}`
    expect(chatName(id)).toBeUndefined()
    setChatName(id, '  plans  ')
    expect(chatName(id)).toBe('plans')
    expect(map.get('bismuth-chat-names-v1')).toContain('"name":"plans"')
})

test('a blank name clears it back to the conversation title', () => {
    const id = `chat-${crypto.randomUUID()}`
    setChatName(id, 'plans')
    setChatName(id, '   ')
    expect(chatName(id)).toBeUndefined()
})

test('names are per chat', () => {
    const a = `chat-${crypto.randomUUID()}`
    const b = `chat-${crypto.randomUUID()}`
    setChatName(a, 'one')
    setChatName(b, 'two')
    expect([chatName(a), chatName(b)]).toEqual(['one', 'two'])
})
