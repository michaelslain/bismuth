// What every box and note of the map reads: where things are on the pane now, and what is lit.
import type { Cell, MapNode, Rect } from './nestedMap'

export type MapScreen = {
    /** A place on the map, in px of the pane. */
    at: (r: Rect) => Rect
    pane: () => { w: number; h: number }
    cell: () => Cell
    zoom: () => number
    colorOf: (node: MapNode) => string
    /** The character a note has on the graph: `.`, `o` or `@`. */
    glyph: (id: string) => string
    /** Notes being looked for. */
    lit: () => ReadonlySet<string> | null
    /** The box under the pointer. */
    hovered: () => MapNode | null
    onHover: (node: MapNode | null) => void
    /** A note of `node` is under the pointer, or none is. */
    onHoverNote: (id: string | null, node: MapNode) => void
    onEnter: (node: MapNode) => void
    onNote: (id: string) => void
}
