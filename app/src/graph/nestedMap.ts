// The groups of the graph as one map: every group has a place inside the group that holds it, down
// to the notes, and a camera moves over the whole of it. Zooming in only ever makes a place bigger;
// what a box shows depends on the room it has (`insideOf`).
import type { GraphEdge, GraphNode } from '../../../core/src/graph'
import { displayWidth } from '../editor/tableModel'
import { linksBetween, OWN_PICK, stepInto, viewOf, type GroupLink, type Nest, type NestView, type NoteGroup, type Step } from './groupNest'

export type Rect = { x: number; y: number; w: number; h: number }
export type Cell = { w: number; h: number }

export type MapNode = {
    /** The steps that lead here, as one string. */
    key: string
    /** Null for the whole graph. */
    group: NoteGroup | null
    steps: Step[]
    /** Its place, in px of the pane at rest. */
    rect: Rect
    parent: MapNode | null
    view: NestView
    /** The groups inside it, biggest first. None: it opens into its notes. */
    children: MapNode[]
    links: GroupLink[]
    /** Its notes, best linked first, each at its place. */
    notes: { node: GraphNode; x: number; y: number }[]
    noteLinks: { a: number; b: number }[]
}

export type MapOptions = {
    nest: Nest
    edges: GraphEdge[]
    /** The slider's level. */
    top: number
    /** The most boxes side by side. */
    most: number
    /** The level picked inside a group (`stepKey`). */
    shown?: ReadonlyMap<string, number>
    width: number
    height: number
}

export const stepKey = (s: Step) => `${s.level}:${s.hub ?? 'loose'}`

/** The share of a box its boxes fill. The rest is ground for the lines. */
const FILL = 0.4
/** The least room between two boxes, as a share of the box they are in. */
const GAP = 0.03
/** A box this much wider than tall reads best. */
const ASPECT = 1.95
/** Room kept at a box's edges for its frame and name, as shares of it. */
const PAD = { left: 0.035, right: 0.035, top: 0.13, bottom: 0.07 }
/** The notes of a group keep further in, for their names. */
const NOTES_PAD = { left: 0.06, right: 0.16, top: 0.17, bottom: 0.13 }

/** Boxes at `at`, pushed apart inside the unit square until none touch. Each is near its place. */
export function placeBoxes(at: { x: number; y: number; size: number }[], stretch = 1): Rect[] {
    if (!at.length) return []
    const span = (v: number[]) => {
        const lo = Math.min(...v)
        const d = Math.max(...v) - lo
        return (x: number) => (d > 1e-9 ? (x - lo) / d : 0.5)
    }
    const sx = span(at.map(a => a.x))
    const sy = span(at.map(a => a.y))
    const mean = at.reduce((s, a) => s + Math.sqrt(a.size), 0) / at.length
    const share = at.map(a => Math.min(1.3, Math.max(0.94, Math.sqrt(a.size) / mean)))
    let unit = Math.min(0.6, Math.sqrt(FILL / share.reduce((s, v) => s + v * v, 0)))
    for (let tries = 0; tries < 24; tries++) {
        const k = Math.min(stretch, 0.9 / (unit * 1.3))
        const boxes = at.map((a, i) => {
            const w = share[i]! * unit * k
            const h = (share[i]! * unit) / k
            // Two at one place part on a small spiral, each its own way.
            const turn = i * 2.4
            const off = 0.004 * Math.sqrt(i)
            return { w, h, x: sx(a.x) * (1 - w) + w / 2 + off * Math.cos(turn), y: sy(a.y) * (1 - h) + h / 2 + off * Math.sin(turn) }
        })
        if (spread(boxes)) return boxes.map(b => ({ x: b.x - b.w / 2, y: b.y - b.h / 2, w: b.w, h: b.h }))
        unit *= 0.92
    }
    // Too crowded to keep their places: rows, in reading order.
    const cols = Math.ceil(Math.sqrt(at.length))
    const rows = Math.ceil(at.length / cols)
    return at.map((_, i) => ({ x: (i % cols) / cols + 0.1 / cols, y: Math.floor(i / cols) / rows + 0.1 / rows, w: 0.8 / cols, h: 0.8 / rows }))
}

function spread(boxes: Rect[]): boolean {
    for (let pass = 0; pass < 400; pass++) {
        let moved = false
        for (let i = 0; i < boxes.length; i++)
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i]!
                const b = boxes[j]!
                const ox = (a.w + b.w) / 2 + GAP - Math.abs(a.x - b.x)
                const oy = (a.h + b.h) / 2 + GAP - Math.abs(a.y - b.y)
                if (ox <= 1e-4 || oy <= 1e-4) continue
                moved = true
                const axis = ox < oy ? 'x' : 'y'
                const s = ((a[axis] < b[axis] || (a[axis] === b[axis] && i < j) ? -1 : 1) * Math.min(ox, oy)) / 2.6
                a[axis] += s
                b[axis] -= s
            }
        for (const b of boxes) {
            b.x = Math.min(1 - b.w / 2, Math.max(b.w / 2, b.x))
            b.y = Math.min(1 - b.h / 2, Math.max(b.h / 2, b.y))
        }
        if (!moved) return true
    }
    return false
}

/** Notes the layout left on one spot, set around it. */
function apart<T extends { x: number; y: number }>(at: T[]): T[] {
    const spots = new Map<string, T[]>()
    for (const a of at) {
        const key = `${a.x},${a.y}`
        const same = spots.get(key)
        if (same) same.push(a)
        else spots.set(key, [a])
    }
    if (spots.size === at.length) return at
    const span = Math.max(1, ...['x', 'y'].map(k => at.reduce((m, a) => Math.max(m, a[k as 'x']), -Infinity) - at.reduce((m, a) => Math.min(m, a[k as 'x']), Infinity)))
    for (const same of spots.values()) same.forEach((a, i) => ((a.x += span * 0.03 * Math.sqrt(i) * Math.cos(i * 2.4)), (a.y += span * 0.03 * Math.sqrt(i) * Math.sin(i * 2.4))))
    return at
}

const inset = (r: Rect, pad: typeof PAD): Rect => ({
    x: r.x + r.w * pad.left,
    y: r.y + r.h * pad.top,
    w: r.w * (1 - pad.left - pad.right),
    h: r.h * (1 - pad.top - pad.bottom),
})
const within = (o: Rect, r: Rect): Rect => ({ x: o.x + r.x * o.w, y: o.y + r.y * o.h, w: r.w * o.w, h: r.h * o.h })

/** The map of a graph. What is inside a box is worked out the first time it is asked for. */
export function buildMap(o: MapOptions): MapNode {
    const make = (group: NoteGroup | null, steps: Step[], rect: Rect, parent: MapNode | null): MapNode => {
        let view: NestView | undefined
        let children: MapNode[] | undefined
        let links: GroupLink[] | undefined
        let notes: MapNode['notes'] | undefined
        let noteLinks: MapNode['noteLinks'] | undefined
        const node: MapNode = {
            key: steps.map(stepKey).join('/'),
            group,
            steps,
            rect,
            parent,
            get view() {
                return (view ??= viewOf(o.nest, steps, o.top, o.most))
            },
            get children() {
                if (children) return children
                const groups = node.view.groups ?? []
                // The whole graph has no frame to keep clear of.
                const room = parent ? inset(rect, PAD) : { x: rect.x + rect.w * 0.008, y: rect.y + rect.h * 0.015, w: rect.w * 0.984, h: rect.h * 0.97 }
                const places = placeBoxes(
                    // The map's y runs up, the pane's down.
                    groups.map(g => ({ x: g.x, y: -g.y, size: g.nodes.length })),
                    Math.min(2, Math.max(0.8, Math.sqrt(ASPECT / (room.w / room.h)))),
                )
                return (children = groups.map((g, i) => {
                    const step = stepInto(node.view, g)
                    const shown = o.shown?.get(stepKey(step))
                    return make(g, [...steps, shown === undefined ? step : { ...step, shown: shown === OWN_PICK ? undefined : shown }], within(room, places[i]!), node)
                }))
            },
            get links() {
                return (links ??= linksBetween(node.view.groups ?? [], o.edges))
            },
            get notes() {
                if (notes) return notes
                const room = inset(rect, NOTES_PAD)
                const at = apart(node.view.nodes.map(n => ({ node: n, x: n.position2d?.[0] ?? n.position?.[0] ?? 0, y: -(n.position2d?.[1] ?? n.position?.[1] ?? 0) })))
                const lo = (k: 'x' | 'y') => at.reduce((m, a) => Math.min(m, a[k]), Infinity)
                const hi = (k: 'x' | 'y') => at.reduce((m, a) => Math.max(m, a[k]), -Infinity)
                const [x0, y0] = [lo('x'), lo('y')]
                const [dx, dy] = [hi('x') - x0, hi('y') - y0]
                return (notes = at.map(a => ({
                    node: a.node,
                    x: room.x + room.w * (dx > 1e-9 ? (a.x - x0) / dx : 0.5),
                    y: room.y + room.h * (dy > 1e-9 ? (a.y - y0) / dy : 0.5),
                })))
            },
            get noteLinks() {
                if (noteLinks) return noteLinks
                const index = new Map(node.view.nodes.map((n, i) => [n.id, i]))
                return (noteLinks = o.edges.flatMap(e => {
                    const a = index.get(e.from)
                    const b = index.get(e.to)
                    return a === undefined || b === undefined || a === b ? [] : [{ a, b }]
                }))
            },
        }
        return node
    }
    return make(null, [], { x: 0, y: 0, w: o.width, h: o.height }, null)
}

/** The box `steps` lead to, or the last one on the way that is still there. */
export function nodeAt(map: MapNode, steps: Step[]): MapNode {
    let node = map
    for (const s of steps) {
        const next = node.children.find(c => stepKey(c.steps.at(-1)!) === stepKey(s))
        if (!next) break
        node = next
    }
    return node
}

/** The box that stands in for one that is gone: of those that hold its best linked note, the one nearest its size. */
export function nodeLike(map: MapNode, hub: string, size: number): MapNode {
    let best = map
    let least = Infinity
    let node: MapNode | undefined = map
    while (node) {
        node = node.children.find(c => c.group!.nodes.some(n => n.id === hub))
        if (!node) break
        const off = Math.abs(Math.log(node.group!.nodes.length / size))
        if (off < least) ((least = off), (best = node))
    }
    return best
}

/** Where a group is on the map: its own box, however deep it lies, or else the place its notes take in the
 *  smallest box that holds them (`rect`), and the one of them nearest its middle (`at`). */
export function placeOf(map: MapNode, group: NoteGroup): { node: MapNode; rect?: undefined } | { node: MapNode; rect: Rect; at: { x: number; y: number } } {
    const ids = new Set(group.nodes.map(n => n.id))
    const count = (n: MapNode) => n.group!.nodes.reduce((c, m) => c + +ids.has(m.id), 0)
    const own = (n: MapNode) => n.group?.nodes.length === ids.size
    let node = map
    while (!own(node)) {
        const next = node.children.find(c => c.group!.nodes.length >= ids.size && count(c) === ids.size)
        if (!next) break
        node = next
    }
    if (own(node)) return { node }
    const spots: Rect[] = node.children.length
        ? node.children.filter(c => count(c) > 0).map(c => c.rect)
        : node.notes.filter(n => ids.has(n.node.id)).map(n => ({ x: n.x, y: n.y, w: 0, h: 0 }))
    const [x, y] = [Math.min(...spots.map(s => s.x)), Math.min(...spots.map(s => s.y))]
    const rect = { x, y, w: Math.max(...spots.map(s => s.x + s.w)) - x, h: Math.max(...spots.map(s => s.y + s.h)) - y }
    const off = (p: { x: number; y: number }) => Math.hypot(p.x - x - rect.w / 2, p.y - y - rect.h / 2)
    const at = spots.map(s => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 })).reduce((a, b) => (off(b) < off(a) ? b : a))
    return { node, rect, at }
}

/** The deepest box that holds a note. */
export function nodeOfNote(map: MapNode, id: string): MapNode {
    let node = map
    for (;;) {
        const next = node.children.find(c => c.group!.nodes.some(n => n.id === id))
        if (!next) return node
        node = next
    }
}

/** What a box has room for: its name alone, a list of what is in it, or the things themselves. */
export type Inside = 'name' | 'list' | 'open'

/** A box opens once the boxes in it have room for most of their names, in rows and characters. */
const CHILD_ROWS = 2.2
const childCols = (g: NoteGroup) => Math.min(15, Math.max(12, displayWidth(g.name) + `${g.nodes.length}`.length + 6))

export function insideOf(node: MapNode, zoom: number, cell: Cell): Inside {
    if (!node.parent) return 'open'
    const cols = (node.rect.w * zoom) / cell.w
    const rows = (node.rect.h * zoom) / cell.h
    if (rows < 3 || cols < 12) return 'name'
    if (rows < 9 || cols < 34) return 'list'
    if (node.children.length)
        return node.children.every(c => (c.rect.w * zoom) / cell.w >= childCols(c.group!) && (c.rect.h * zoom) / cell.h >= CHILD_ROWS) ? 'open' : 'list'
    // Notes come out once a fair share of them can be named.
    return cols * rows >= Math.min(node.view.nodes.length, 60) * 38 ? 'open' : 'list'
}

/** The least zoom at which a box shows its notes themselves, looking no further than `most`. */
export function openZoom(node: MapNode, from: number, most: number, cell: Cell): number {
    if (node.children.length) return from
    let z = from
    while (z < most && insideOf(node, z, cell) !== 'open') z *= 1.05
    return Math.min(z, Math.max(from, most))
}

/** `s` cut to `max` characters of the grid; a wide character takes two. */
export function clip(s: string, max: number): string {
    if (displayWidth(s) <= max) return s
    let out = ''
    for (const ch of s) {
        if (displayWidth(out + ch) > max - 1) break
        out += ch
    }
    return `${out}…`
}

/** Where each note's name goes, the best linked first: right of it, left where the box ends too soon,
 *  or null with no room. `at` is in px on the pane, `box` the group's place there. */
export function nameNotes(at: { x: number; y: number; label: string }[], cell: Cell, box: Rect): ('left' | 'right' | null)[] {
    const taken: { y: number; from: number; to: number }[] = []
    const free = (y: number, from: number, to: number) => taken.every(t => Math.abs(t.y - y) >= cell.h * 0.9 || to <= t.from || from >= t.to)
    return at.map(n => {
        const long = (displayWidth(n.label) + 2) * cell.w
        const right = n.x + long < box.x + box.w - cell.w
        for (const side of right ? (['right', 'left'] as const) : (['left', 'right'] as const)) {
            const [from, to] = side === 'right' ? [n.x - cell.w, n.x + long] : [n.x - long, n.x + cell.w]
            if ((side === 'left' && from < box.x + cell.w) || !free(n.y, from, to)) continue
            taken.push({ y: n.y, from, to })
            return side
        }
        return null
    })
}
