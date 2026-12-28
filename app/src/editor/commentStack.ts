// app/src/editor/commentStack.ts
// Where comment cards sit in a note editor's right margin. Pure numbers, no DOM: the margin layer
// (CommentMargin.tsx) measures line tops and card heights and asks this module for each card's top.

/** A margin thread's width in px: the nine-cell gutter, then the words, which wrap inside it. */
export const CARD_WIDTH = 280
/** Space between the prose column and a margin thread, and between the thread and the pane edge. */
export const CARD_GAP = 16
/** Vertical space between two stacked cards. */
const CARD_STACK_GAP = 8

/** About how many characters of a comment one row of its card holds. */
const ROW_CHARS = 28

/** The words of a link, without its address. */
const shown = (text: string): string =>
    text.replace(/\[\[(?:[^[\]|\n]*\|)?([^[\]|\n]*)\]\]/g, '$1').replace(/\[([^[\]\n]*)\]\((?:[^()[\n]|\([^()[\n]*\))*\)/g, '$1')

/** How tall a folded card with these words is, about, before it has been drawn and measured. `row` is one
 *  line of it. */
export const likelyHeight = (text: string, row: number): number =>
    row * shown(text).split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / ROW_CHARS)), 0)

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
