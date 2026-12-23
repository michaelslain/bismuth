import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import {
    diagramSize,
    MAX_SIZES,
    rememberDiagramSize,
    resetDiagramSizes,
    STORAGE_KEY,
} from './diagramSizes'

const store = new Map<string, string>()
const g = globalThis as { localStorage?: unknown }
const before = Object.getOwnPropertyDescriptor(g, 'localStorage')
beforeAll(() => {
    g.localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
    }
})
// The stub is a partial one: the files run after this one must not see it.
afterAll(() => {
    if (before) Object.defineProperty(g, 'localStorage', before)
    else delete g.localStorage
})

beforeEach(() => {
    store.clear()
    resetDiagramSizes()
})

test('a remembered size comes back after a restart', () => {
    rememberDiagramSize('graph TD\n a-->b', { w: 120.4, h: 240 })
    resetDiagramSizes()
    expect(diagramSize('graph TD\n a-->b')).toEqual({ w: 120, h: 240 })
    expect(diagramSize('graph TD\n a-->c')).toBeNull()
})

test('an empty size is not remembered', () => {
    rememberDiagramSize('pie', { w: 0, h: 200 })
    expect(diagramSize('pie')).toBeNull()
})

test('the oldest entry goes past the cap', () => {
    for (let i = 0; i <= MAX_SIZES; i++) rememberDiagramSize(`g${i}`, { w: 10, h: 10 })
    expect(diagramSize('g0')).toBeNull()
    expect(diagramSize(`g${MAX_SIZES}`)).toEqual({ w: 10, h: 10 })
})

test('unreadable storage starts empty', () => {
    store.set(STORAGE_KEY, '{not json')
    resetDiagramSizes()
    expect(diagramSize('x')).toBeNull()
})
