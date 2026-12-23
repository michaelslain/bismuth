// app/src/editor/embedPlace.ts
//
// Where a note shown inside another one (`![[Name]]`) sits on the page around it.
import { Facet } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { noteViewOf } from './columnHost'

/** The editor whose text holds an embed (a page, or a column of one) and the embed's position there. */
export type EmbedPlace = { view: EditorView; pos: number }

export const embedPlaceFacet = Facet.define<() => EmbedPlace | null, () => EmbedPlace | null>({
    combine: v => v[0] ?? (() => null),
})

/** The place on the outermost page that `pos` of `view` belongs to: itself in a note of its own, the
 *  embed's line when `view` is a note shown inside another. */
export function placeOnPage(view: EditorView, pos: number): EmbedPlace {
    let place: EmbedPlace = { view, pos }
    for (;;) {
        const around = noteViewOf(place.view).state.facet(embedPlaceFacet)()
        if (!around) return place
        place = around
    }
}
