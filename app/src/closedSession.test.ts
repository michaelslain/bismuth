import { test, expect, beforeEach } from 'bun:test'
import {
    pushSession,
    pushClosedSession,
    popClosedSession,
    closedWindowLayouts,
    adoptClosedWindows,
    renameInStoredLayouts,
    deleteFromStoredLayouts,
} from './closedSession'
import { makeTab, serializeTabs, splitLeaf, type Tab } from './panes'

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

const saved = (tabs: Tab[], vault?: string) => serializeTabs(tabs, tabs[0]?.id ?? null, 7, vault)
const contents = (blob: string) => JSON.stringify(JSON.parse(blob).tabs)

test('a rename reaches closed windows and the reopen stack of the same vault only', () => {
    const tab = { ...makeTab('Trips/rome.md'), name: 'mine', pinned: true }
    store.set('bismuth-tabs-v1', saved([tab], '/v'))
    store.set('bismuth-tabs-v1:own', saved([tab], '/v'))
    store.set('bismuth-tabs-v1:shut', saved([tab], '/v'))
    store.set('bismuth-tabs-v1:other', saved([tab], '/w'))
    store.set('bismuth-tabs-v1:old', saved([tab]))
    pushClosedSession(saved([tab], '/v'))
    pushClosedSession('{broken')
    renameInStoredLayouts('/v', 'own', 'Trips', 'Travel')
    const after = saved([{ ...tab, root: { ...tab.root, content: 'Travel/rome.md' } as Tab['root'] }], '/v')
    expect(store.get('bismuth-tabs-v1:shut')).toBe(after)
    expect(store.get('bismuth-tabs-v1')).toBe(after)
    // this window's own layout is its tabs signal's to write
    expect(store.get('bismuth-tabs-v1:own')).toBe(saved([tab], '/v'))
    expect(store.get('bismuth-tabs-v1:other')).toBe(saved([tab], '/w'))
    expect(store.get('bismuth-tabs-v1:old')).toBe(saved([tab]))
    expect(popClosedSession()).toBe('{broken')
    expect(popClosedSession()).toBe(after)
})

test('a delete drops the panes and tabs that showed the file, keeping the rest', () => {
    const gone = makeTab('a.md')
    const split = makeTab('a.md')
    split.root = splitLeaf(split.root, split.focusId, 'row', 'b.md').root
    store.set('bismuth-tabs-v1:shut', saved([gone, split], '/v'))
    deleteFromStoredLayouts('/v', 'own', 'a.md')
    const out = JSON.parse(store.get('bismuth-tabs-v1:shut')!)
    expect(out.tabs).toHaveLength(1)
    expect(out.tabs[0].root.content).toBe('b.md')
    expect(out.tabs[0].focusId).toBe(out.tabs[0].root.id)
    expect(out.savedAt).toBe(7)
    expect(contents(store.get('bismuth-tabs-v1:shut')!)).not.toContain('a.md')
})
