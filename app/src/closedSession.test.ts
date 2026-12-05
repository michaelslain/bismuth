import { test, expect, beforeEach } from 'bun:test'
import {
    pushSession,
    pushClosedSession,
    popClosedSession,
    closedWindowLayouts,
    adoptClosedWindows,
} from './closedSession'

/** Minimal in-memory Storage stub (Bun test env has no localStorage). */
function installMemoryStorage(): Map<string, string> {
    const map = new Map<string, string>()
    ;(globalThis as any).localStorage = {
        getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
        setItem: (k: string, v: string) => {
            map.set(k, String(v))
        },
        removeItem: (k: string) => {
            map.delete(k)
        },
        get length() {
            return map.size
        },
        key: (i: number) => [...map.keys()][i] ?? null,
    }
    return map
}
let store: Map<string, string>
beforeEach(() => {
    store = installMemoryStorage()
})

test('pushSession appends most-recent last', () => {
    expect(pushSession(['a', 'b'], 'c')).toEqual(['a', 'b', 'c'])
})

test('pushSession caps the stack, dropping the oldest', () => {
    const start = Array.from({ length: 10 }, (_, i) => `s${i}`)
    const out = pushSession(start, 'new') // cap is 10
    expect(out.length).toBe(10)
    expect(out[0]).toBe('s1') // s0 dropped
    expect(out[9]).toBe('new')
})

test('push then pop round-trips through localStorage (LIFO)', () => {
    pushClosedSession('first')
    pushClosedSession('second')
    expect(popClosedSession()).toBe('second')
    expect(popClosedSession()).toBe('first')
    expect(popClosedSession()).toBeNull()
})

test('popClosedSession returns null when empty', () => {
    expect(popClosedSession()).toBeNull()
})

test('survives a fresh module read of the same storage (cross-window/relaunch)', () => {
    pushClosedSession('blob')
    // Simulate another window reading the same shared localStorage.
    expect(popClosedSession()).toBe('blob')
})

test('tolerates malformed stored JSON', () => {
    ;(globalThis as any).localStorage.setItem(
        'bismuth-closed-sessions-v1',
        '{not json',
    )
    expect(popClosedSession()).toBeNull()
    pushClosedSession('ok')
    expect(popClosedSession()).toBe('ok')
})

test('popClosedSession skips and drops layouts not worth reopening', () => {
    pushClosedSession('real')
    pushClosedSession('junk-1')
    pushClosedSession('junk-2')
    expect(popClosedSession(b => b === 'real')).toBe('real')
    expect(popClosedSession()).toBeNull()
})

const layout = (savedAt?: number) =>
    JSON.stringify({ tabs: [], activeTabId: null, ...(savedAt ? { savedAt } : {}) })

test('closedWindowLayouts: closed second windows only, oldest first, never main', () => {
    const out = closedWindowLayouts(
        [
            ['bismuth-tabs-v1', layout(5)],
            ['bismuth-tabs-v1:new', layout(30)],
            ['bismuth-tabs-v1:open', layout(40)],
            ['bismuth-tabs-v1:old', layout(10)],
            ['bismuth-closed-tabs-v1:old', '[]'],
            ['other', 'x'],
        ],
        new Set(['main', 'open']),
    )
    expect(out.map(w => w.windowId)).toEqual(['old', 'new'])
})

test('adoptClosedWindows: moves closed windows onto the stack and clears their keys', () => {
    store.set('bismuth-tabs-v1', layout(1))
    store.set('bismuth-tabs-v1:a', layout(20))
    store.set('bismuth-closed-tabs-v1:a', '[]')
    store.set('bismuth-tabs-v1:b', layout(10))
    store.set('bismuth-tabs-v1:blank', layout(30))
    store.set('bismuth-tabs-v1:live', layout(40))
    const n = adoptClosedWindows(new Set(['main', 'live']), b => b !== layout(30))
    expect(n).toBe(2)
    expect([...store.keys()].sort()).toEqual([
        'bismuth-closed-sessions-v1',
        'bismuth-tabs-v1',
        'bismuth-tabs-v1:live',
    ])
    // Newest closed window first; the blank one was dropped, not stacked.
    expect(popClosedSession()).toBe(layout(20))
    expect(popClosedSession()).toBe(layout(10))
    expect(popClosedSession()).toBeNull()
})
