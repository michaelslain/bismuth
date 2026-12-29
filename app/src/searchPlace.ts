// app/src/searchPlace.ts
// Where a search hit on handwriting stands in its file, and opening the file there.
import { inkAnchor } from './editor/lineAnchor'
import { setPendingAnchor } from './pendingAnchor'
import { openAtPage } from './pendingPage'
import type { MatchSnippet } from './searchOpts'

/** A page of a drawing or PDF, or the line a note's draw fence starts on, both counted from 1. */
export type SearchPlace = { page: number } | { fence: number }

/** The place a snippet opens its file at; undefined for typed text, which opens it where it was left. */
export function placeOf(s: MatchSnippet | undefined): SearchPlace | undefined {
    if (!s?.ink) return undefined
    if (s.page) return { page: s.page }
    // the words stand in for the strokes, on the line under the fence's first
    return { fence: s.line - 1 }
}

export function openAtPlace(path: string, place: SearchPlace | undefined, open: () => string | void): void {
    if (!place) return void open()
    if ('page' in place) return openAtPage(path, place.page - 1, open)
    const heading = inkAnchor(place.fence)
    setPendingAnchor(path, heading)
    open()
    // a note already open keeps its editor, which scrolls on the event instead
    window.dispatchEvent(new CustomEvent('bismuth-reveal-heading', { detail: { path, heading } }))
}
