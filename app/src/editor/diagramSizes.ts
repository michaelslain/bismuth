// app/src/editor/diagramSizes.ts
//
// The natural size each mermaid diagram drew at, remembered across restarts, so a diagram that is
// still loading holds the exact space it will take (MermaidDiagram's placeholder) and nothing below
// it jumps when it lands. The slow draw is the first one after the app starts, when mermaid's code
// loads, so an in-memory cache alone would be empty exactly when it is needed.
//
// Keyed by the source alone: the theme changes colours, not layout. A diagram never drawn before
// has no entry, and its placeholder falls back to a default height.
//
// No framework imports; storage is optional so the cache is testable under `bun test`.
import { hashSource } from './blockHeights'

export type DiagramSize = { w: number; h: number }

/** Entries kept before the oldest is dropped. */
export const MAX_SIZES = 500
export const STORAGE_KEY = 'bismuth.mermaidSizes.v1'

type Store = Pick<Storage, 'getItem' | 'setItem'>

const storage = (): Store | null => {
    try {
        return (globalThis as { localStorage?: Store }).localStorage ?? null
    } catch {
        return null
    }
}

let sizes: Map<string, DiagramSize> | null = null

const load = (): Map<string, DiagramSize> => {
    if (sizes) return sizes
    sizes = new Map()
    try {
        const raw = storage()?.getItem(STORAGE_KEY)
        const entries = raw ? (JSON.parse(raw) as [string, DiagramSize][]) : []
        for (const [k, v] of entries)
            if (v && v.w > 0 && v.h > 0) sizes.set(k, { w: v.w, h: v.h })
    } catch {
        // unreadable or blocked storage: start empty
    }
    return sizes
}

/** `<length>:<hash>` of the diagram's source. */
export const diagramSizeKey = (source: string): string =>
    `${source.length}:${hashSource(source)}`

/** The size `source` drew at last time, or null. */
export const diagramSize = (source: string): DiagramSize | null =>
    load().get(diagramSizeKey(source)) ?? null

/** Remember the natural size `source` drew at. Sizes under 1px are ignored. */
export function rememberDiagramSize(source: string, size: DiagramSize): void {
    if (!(size.w >= 1 && size.h >= 1)) return
    const m = load()
    const key = diagramSizeKey(source)
    const old = m.get(key)
    if (old && old.w === size.w && old.h === size.h) return
    m.delete(key) // re-insert at the end: Map order is the eviction order
    m.set(key, { w: Math.round(size.w), h: Math.round(size.h) })
    while (m.size > MAX_SIZES) m.delete(m.keys().next().value!)
    try {
        storage()?.setItem(STORAGE_KEY, JSON.stringify([...m]))
    } catch {
        // full or blocked storage: the size still holds for this session
    }
}

/** Test seam: forget the in-memory copy so the next read goes back to storage. */
export const resetDiagramSizes = (): void => {
    sizes = null
}
