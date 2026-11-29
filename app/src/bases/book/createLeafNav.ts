// app/src/bases/book/createLeafNav.ts
// Where the reader is in the book's leaves. Two steps, because the layout the pane fits depends on
// the leaf (the spread on screen sets the page shape) and the leaf follows the layout when it flips:
// `createLeaf` makes the signal first, `createLeafNav` follows the layout once that exists.

import { createComputed, createEffect, createMemo, createSignal, untrack } from 'solid-js'
import { spreadFor, type BookLayout } from '../../../../core/src/bases/bookPages'
import { clamp } from '../../math'
import { retargetLeaf } from '../bookNav'

/** The leaf each book was last on, for the session. */
const leafMemory = new Map<string, number>()

/** The leaf signal: where the caller says to open, else where this book was last left, else the first. */
export function createLeaf(props: { start?: { leaf: number } }, memoryKey: () => string | undefined) {
    return createSignal(props.start ? props.start.leaf : (leafMemory.get(memoryKey() ?? '') ?? 0))
}

export type LeafNavInput = {
    leaf: () => number
    setLeaf: (leaf: number) => void
    count: () => number
    /** False until every PDF's page count is known: the place cannot be told before. */
    counted: () => boolean
    layout: () => BookLayout
    /** True once the pane has a size, so a layout is a real fit rather than the first guess. */
    measured: () => boolean
    memoryKey: () => string | undefined
}

/** The leaf clamped to the book, remembered per book, retargeted when the layout flips, and the
 *  spread it sits on. */
export function createLeafNav(o: LeafNavInput) {
    const cur = () => clamp(o.leaf(), 0, o.count() - 1)
    createEffect(() => {
        const key = o.memoryKey()
        if (key && o.counted()) leafMemory.set(key, cur())
    })

    let prevLayout = o.layout()
    createComputed(() => {
        const l = o.layout()
        if (!o.measured() || !o.counted() || l === prevLayout) return
        o.setLeaf(retargetLeaf(untrack(cur), untrack(o.count), prevLayout, l))
        prevLayout = l
    })
    const spread = createMemo(() => spreadFor(cur(), o.count(), o.layout()))
    return { cur, spread }
}
