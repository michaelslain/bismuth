// app/src/searchPlace.ts
// Where a search hit on handwriting stands in its file, and opening the file there.
import { setPendingAnchor } from './pendingAnchor'
import { openAtPage } from './pendingPage'
import type { MatchSnippet } from './searchOpts'

/** A page of a drawing or PDF, or a line of a note, both counted from 1. */
export type SearchPlace = { page: number } | { line: number }

/** The place a snippet opens its file at; undefined for typed text, which opens it where it was left. */
export function placeOf(s: MatchSnippet | undefined): SearchPlace | undefined {
    if (!s?.ink) return undefined
    if (s.page) return { page: s.page }
    // the strokes are folded away, so the line to show is the one above their fence, which they are drawn on
    return { line: Math.max(1, s.line - 2) }
}

export function openAtPlace(path: string, place: SearchPlace | undefined, open: () => void): void {
    if (!place) return open()
    if ('page' in place) return openAtPage(path, place.page - 1, open)
    const heading = `L${place.line}`
    setPendingAnchor(path, heading)
    open()
    // a note already open keeps its editor, which scrolls on the event instead
    window.dispatchEvent(new CustomEvent('bismuth-reveal-heading', { detail: { path, heading } }))
}
