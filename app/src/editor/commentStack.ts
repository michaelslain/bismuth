import type { NoteComment } from '../../../core/src/noteComments'

// app/src/editor/commentStack.ts
// Where comment cards sit in a note editor's right margin. Pure numbers, no DOM: the margin layer
// (CommentMargin.tsx) measures line tops and card heights and asks this module for each card's top.

/** A margin thread's width in px: the nine-cell gutter, then the words, which wrap inside it. */
export const CARD_WIDTH = 280
/** Space between the prose column and a margin thread, and between the thread and the pane edge. */
export const CARD_GAP = 16
/** Vertical space between two stacked cards. */
export const CARD_STACK_GAP = 8

export type StackItem = {
    key: string
    /** The top the card wants: its line's top, in the layer's coordinates. */
    top: number
    height: number
}

/** Each card's top, keyed by `key`. A card sits level with its line unless the card above it still
 *  occupies that spot, in which case it starts `gap` below that card, so cards never overlap and
 *  later ones push down. Input order does not matter; ties keep input order. */
export function stackCards(
    items: StackItem[],
    gap = CARD_STACK_GAP,
): Map<string, number> {
    const sorted = items
        .map((it, i) => ({ it, i }))
        .sort((a, b) => a.it.top - b.it.top || a.i - b.i)
    const out = new Map<string, number>()
    let floor = -Infinity
    for (const { it } of sorted) {
        const top = Math.max(it.top, floor)
        out.set(it.key, top)
        floor = top + it.height + gap
    }
    return out
}

/** The strip a margin card needs at the pane's right edge: the card with a gap on both sides. */
export const MARGIN_RESERVE = CARD_WIDTH + 2 * CARD_GAP

/** True when a pane `innerWidth` wide (its left padding excluded) holds the prose column at its full
 *  width plus the margin strip. The layer then reserves the strip and the column centres in what
 *  is left, so a pane need not be wide enough for a card on BOTH sides of a centred column. */
export function marginFits(innerWidth: number, columnWidth: number): boolean {
    return innerWidth >= columnWidth + MARGIN_RESERVE
}

/** A comment card's identity: its content, not its offset, so edits above it keep a half-typed reply. */
export function commentCardKey(c: NoteComment): string {
    return `${c.anchor?.text ?? ''}\u0000${c.entries[0]?.text ?? ''}`
}
