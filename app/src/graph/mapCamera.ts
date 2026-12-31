// The camera over the map of groups (nestedMap.ts): what part of it the pane shows, and how the
// camera gets from one place to another without a jump.
import { openZoom, type Cell, type MapNode, type Rect } from './nestedMap'

/** The map's point at the pane's top left corner, and how many times bigger than at rest it is. */
export type Camera = { x: number; y: number; z: number }
export type Size = { w: number; h: number }

export const REST: Camera = { x: 0, y: 0, z: 1 }

export const onPane = (r: Rect, c: Camera): Rect => ({ x: (r.x - c.x) * c.z, y: (r.y - c.y) * c.z, w: r.w * c.z, h: r.h * c.z })

/** Never further out than the whole map, and never off its edge, or no more so than `was`: a camera beside what
 *  covers the pane (`cameraBeside`) is moved on from where it is, without a jump. */
export function clampCamera(c: Camera, pane: Size, was: Camera = REST): Camera {
    const z = Math.max(Math.min(1, was.z), c.z)
    const keep = (v: number, at: number, size: number) => {
        // Bare px at the two edges of the pane.
        const before = Math.max(0, -at * was.z)
        const after = Math.max(0, size - (size - at) * was.z)
        return Math.min(size - (size - after) / z, Math.max(0 - before / z, v))
    }
    return { x: keep(c.x, was.x, pane.w), y: keep(c.y, was.y, pane.h), z }
}

/** On a point, in the middle of the pane left of `covered` px. The map's edge may come as far in as what covers it. */
function cameraBeside(x: number, y: number, zoom: number, pane: Size, covered: number): Camera {
    const wide = pane.w - covered
    const z = Math.max(wide / pane.w, zoom)
    const keep = (v: number, size: number, room: number) => (room / z >= size ? (size - room / z) / 2 : Math.min(size - room / z, Math.max(0, v)))
    return { x: keep(x - wide / z / 2, pane.w, wide), y: keep(y - pane.h / z / 2, pane.h, pane.h), z }
}

/** `z` with the point under (`px`, `py`) kept where it is. */
export const zoomAt = (c: Camera, z: number, px: number, py: number): Camera => ({ x: c.x + px / c.z - px / z, y: c.y + py / c.z - py / z, z })

/** The share of the pane a place fills once the camera has gone to it. */
const FIT = 0.94

const fitZoom = (r: Rect, pane: Size) => Math.min((pane.w * FIT) / r.w, (pane.h * FIT) / r.h)

export const cameraAt = (x: number, y: number, z: number, pane: Size): Camera => clampCamera({ x: x - pane.w / z / 2, y: y - pane.h / z / 2, z }, pane)

export const cameraOn = (r: Rect, pane: Size): Camera => cameraAt(r.x + r.w / 2, r.y + r.h / 2, fitZoom(r, pane), pane)

/** `to`, on its way into a box of notes, led so that the closest zoom has the box in the middle, or as
 *  much of it as fits: from a corner of it a person would end up on bare ground. */
export function ledInto(to: Camera, from: Camera, node: MapNode, pane: Size, most: number): Camera {
    const r = node.rect
    if (!node.parent || node.children.length || to.z < from.z || r.w * to.z < pane.w * 0.3) return to
    const share = from.z >= most ? 0.5 : Math.min(1, Math.log(to.z / from.z) / Math.log(most / from.z))
    const axis = (at: number, start: number, length: number, room: number) =>
        length <= room ? start + (length - room) / 2 : Math.min(start + length - room, Math.max(start, at))
    const x = axis(to.x, r.x, r.w, pane.w / to.z)
    const y = axis(to.y, r.y, r.h, pane.h / to.z)
    return { ...to, x: to.x + (x - to.x) * share, y: to.y + (y - to.y) * share }
}

/** On a box, near enough to see its notes: a small pane shows a part of it. With `covered` px of the pane under
 *  something at its right, all of the box is beside that. */
export function cameraIn(node: MapNode, pane: Size, cell: Cell, at?: { x: number; y: number }, covered = 0): Camera {
    if (!node.parent) return REST
    const r = node.rect
    if (covered) return cameraBeside(r.x + r.w / 2, r.y + r.h / 2, fitZoom(r, { w: pane.w - covered, h: pane.h }), pane, covered)
    const fit = fitZoom(r, pane)
    const z = Math.min(openZoom(node, fit, Infinity, cell), deepest(node, pane, cell))
    return z > fit && at ? cameraAt(at.x, at.y, z, pane) : cameraAt(r.x + r.w / 2, r.y + r.h / 2, z, pane)
}

/** On a part of a box, near enough to see what is in it and no nearer than the box needs. A part too big for
 *  the pane that near has its middle on bare ground, so the camera goes to `at`. */
export function cameraOver(part: Rect, node: MapNode, pane: Size, cell: Cell, at: { x: number; y: number }, covered = 0): Camera {
    if (covered) {
        const room = { w: pane.w - covered, h: pane.h }
        return cameraBeside(part.x + part.w / 2, part.y + part.h / 2, Math.min(fitZoom(part, room), deepest(node, room, cell)), pane, covered)
    }
    const fit = fitZoom(part, pane)
    const z = Math.min(openZoom(node, fit, Infinity, cell), deepest(node, pane, cell))
    return z > fit ? cameraAt(at.x, at.y, z, pane) : cameraAt(part.x + part.w / 2, part.y + part.h / 2, z, pane)
}

/** The camera a share of the way. Zoom runs evenly to the eye, and a straight zoom keeps its
 *  centre still all the way. */
export function between(a: Camera, b: Camera, share: number): Camera {
    const t = Math.min(1, Math.max(0, share))
    const z = a.z * (b.z / a.z) ** t
    const s = Math.abs(b.z / a.z - 1) > 1e-6 ? (1 / a.z - 1 / z) / (1 / a.z - 1 / b.z) : t
    return { x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s, z }
}

export const near = (a: Camera, b: Camera, pane: Size) =>
    Math.abs(a.z / b.z - 1) < 0.001 && Math.abs(a.x - b.x) * b.z < 0.3 && Math.abs(a.y - b.y) * b.z < 0.3 && pane.w > 0

const holds = (r: Rect, x: number, y: number) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h

/** The deepest box under a point of the map that is at least `least` px wide on the pane. */
export function boxUnder(map: MapNode, x: number, y: number, z: number, least = 0): MapNode {
    let node = map
    for (;;) {
        const next = node.children.find(c => c.rect.w * z >= least && holds(c.rect, x, y))
        if (!next) return node
        node = next
    }
}

/** Where zooming in at a point leads: the point itself over a box or by a note, and off the bare
 *  ground between them the nearest one, so the wheel never ends in nothing. */
export function towards(map: MapNode, x: number, y: number, z: number): { x: number; y: number } {
    const node = boxUnder(map, x, y, z)
    const spots = node.children.length
        ? node.children.map(({ rect: r }) => ({
              x: Math.min(r.x + r.w * 0.7, Math.max(r.x + r.w * 0.3, x)),
              y: Math.min(r.y + r.h * 0.7, Math.max(r.y + r.h * 0.3, y)),
          }))
        : node.notes
    let best = { x, y }
    let least = Infinity
    for (const s of spots) {
        const d = (s.x - x) ** 2 + (s.y - y) ** 2
        if (d < least) ((least = d), (best = { x: s.x, y: s.y }))
    }
    return best
}

/** The box a person is in: the deepest one in the middle of the pane that fills most of it one way. */
export function boxInView(map: MapNode, c: Camera, pane: Size): MapNode {
    let node = map
    const [x, y] = [c.x + pane.w / c.z / 2, c.y + pane.h / c.z / 2]
    for (;;) {
        const next = node.children.find(n => {
            const [w, h] = [(n.rect.w * c.z) / pane.w, (n.rect.h * c.z) / pane.h]
            return holds(n.rect, x, y) && ((w >= 0.62 && h >= 0.28) || (h >= 0.7 && w >= 0.28))
        })
        if (!next) return node
        node = next
    }
}

/** The closest the camera comes to a box: near enough to tell all its notes apart, and no nearer. */
export function closest(node: MapNode, pane: Size): number {
    const fit = Math.min(pane.w / node.rect.w, pane.h / node.rect.h)
    return fit * (node.children.length ? 6 : Math.max(0.97, Math.sqrt(node.view.nodes.length / 15)))
}

/** How far the wheel goes into a box: a small pane goes on until the box shows its notes. */
export const deepest = (node: MapNode, pane: Size, cell: Cell) => openZoom(node, closest(node, pane), closest(node, pane) * 3, cell)

/** The zoom to read out, in percent: 100 with everything in view, 200 at twice that. */
export const zoomFigure = (z: number) => (z < 10 ? Math.round(z * 100) : Math.round(z * 10) * 10)

/** The camera on a rebuilt map that shows `to` where `from` was. */
export function carry(c: Camera, from: Rect, to: Rect, pane: Size): Camera {
    const z = (c.z * from.w) / to.w
    const at = onPane(from, c)
    return clampCamera({ x: to.x - at.x / z, y: to.y - at.y / z, z }, pane, c)
}
