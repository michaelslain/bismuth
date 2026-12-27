// The map layout's coastlines as data: how the outlines are packed into assets/map/*.json (written by
// app/scripts/build-map-land.ts) and turned into the SVG path of what one view shows. No framework
// imports, no DOM.
import { project, worldToScreen, type Size, type XY } from './mapCoords'

export type LngLat = [lng: number, lat: number]

/** One level of detail, as committed. `land` and `lakes` are packed rings (`packRings`). */
export type LandJson = {
    source: string
    /** The grid the coordinates are rounded to, in degrees. */
    step: number
    land: string
    lakes: string
}

/** A closed outline in world units: x and y run 0 to 1 across the Mercator square, whatever the zoom. */
export type Ring = {
    /** x0, y0, x1, y1, … */
    points: Float64Array
    minX: number
    minY: number
    maxX: number
    maxY: number
}

export type Land = { land: Ring[]; lakes: Ring[] }

// ── packing ─────────────────────────────────────────────────────────────────────────────────────
// Each ring is its point count, then every point's step from the one before it, all as base-128
// integers (a step's sign in its lowest bit). A coast's points are close together, so most steps are
// one byte.

export function packRings(rings: LngLat[][], step: number): string {
    const bytes: number[] = []
    const put = (n: number) => {
        while (n > 127) {
            bytes.push((n % 128) | 128)
            n = Math.floor(n / 128)
        }
        bytes.push(n)
    }
    const putSigned = (n: number) => put(n < 0 ? -2 * n - 1 : 2 * n)
    let x = 0
    let y = 0
    for (const ring of rings) {
        put(ring.length)
        for (const [lng, lat] of ring) {
            const nx = Math.round(lng / step)
            const ny = Math.round(lat / step)
            putSigned(nx - x)
            putSigned(ny - y)
            x = nx
            y = ny
        }
    }
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    return btoa(binary)
}

export function unpackRings(packed: string, step: number): LngLat[][] {
    const binary = atob(packed)
    let at = 0
    const take = () => {
        let n = 0
        let unit = 1
        for (;;) {
            const b = binary.charCodeAt(at++)
            n += (b & 127) * unit
            if (b < 128) return n
            unit *= 128
        }
    }
    const takeSigned = () => {
        const n = take()
        return n % 2 ? -(n + 1) / 2 : n / 2
    }
    const rings: LngLat[][] = []
    let x = 0
    let y = 0
    while (at < binary.length) {
        const ring: LngLat[] = []
        for (let left = take(); left > 0; left--) {
            x += takeSigned()
            y += takeSigned()
            ring.push([x * step, y * step])
        }
        rings.push(ring)
    }
    return rings
}

/** The latitude where the Mercator square ends. Antarctica's outline runs on to the pole, which the
 *  projection cannot place. */
const MAX_LAT = 85.0511

function toRing(outline: LngLat[]): Ring {
    const points = new Float64Array(outline.length * 2)
    const ring = { points, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
    outline.forEach(([lng, lat], i) => {
        const p = project(Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)), lng, 0)
        const x = p.x / 256
        const y = p.y / 256
        points[2 * i] = x
        points[2 * i + 1] = y
        ring.minX = Math.min(ring.minX, x)
        ring.maxX = Math.max(ring.maxX, x)
        ring.minY = Math.min(ring.minY, y)
        ring.maxY = Math.max(ring.maxY, y)
    })
    return ring
}

export function readLand(json: LandJson): Land {
    const rings = (packed: string) => unpackRings(packed, json.step).map(toRing)
    return { land: rings(json.land), lakes: rings(json.lakes) }
}

// ── drawing ─────────────────────────────────────────────────────────────────────────────────────

/** How far past the view's edges an outline is cut, so the cut and its stroke stay out of sight. */
const CLIP_PAD = 8
/** Two points closer than this on screen are drawn as one. */
const MIN_GAP = 0.8

/** An island or a lake smaller than this on screen would be a speck of nothing but its own stroke. */
const MIN_SIZE = 3

/** Which sides of the box a point lies outside of, one bit each. */
function sidesOut(x: number, y: number, w: number, h: number): number {
    return (
        (x < -CLIP_PAD ? 1 : 0) |
        (x > w + CLIP_PAD ? 2 : 0) |
        (y < -CLIP_PAD ? 4 : 0) |
        (y > h + CLIP_PAD ? 8 : 0)
    )
}

/** A closed outline cut to the padded view, one side at a time (Sutherland-Hodgman). */
function clip(points: number[], size: Size): number[] {
    let from = points
    for (const [axis, edge, sign] of [
        [0, -CLIP_PAD, 1],
        [0, size.w + CLIP_PAD, -1],
        [1, -CLIP_PAD, 1],
        [1, size.h + CLIP_PAD, -1],
    ]) {
        const to: number[] = []
        for (let i = 0; i < from.length; i += 2) {
            const j = i === 0 ? from.length - 2 : i - 2
            const a = (from[j + axis] - edge) * sign
            const b = (from[i + axis] - edge) * sign
            if (a >= 0 !== b >= 0) {
                const t = a / (a - b)
                to.push(
                    from[j] + (from[i] - from[j]) * t,
                    from[j + 1] + (from[i + 1] - from[j + 1]) * t,
                )
            }
            if (b >= 0) to.push(from[i], from[i + 1])
        }
        from = to
    }
    return from
}

/** To a tenth of a pixel; `toFixed` costs several times as much, on every step of a pan. */
const tenth = (n: number) => Math.round(n * 10) / 10

/** Every ring the view shows as one SVG path, to fill with `evenodd` (a ring inside another is a
 *  hole). Outlines are cut at the view and thinned to what the screen can show, so the path stays
 *  small at every zoom. */
export function landPath(rings: Ring[], size: Size, centerWorld: XY, zoom: number): string {
    const scale = 256 * 2 ** zoom
    const origin = worldToScreen(0, 0, size, centerWorld)
    let d = ''
    for (const ring of rings) {
        const left = origin.x + ring.minX * scale
        const right = origin.x + ring.maxX * scale
        const top = origin.y + ring.minY * scale
        const bottom = origin.y + ring.maxY * scale
        if (right < -CLIP_PAD || left > size.w + CLIP_PAD) continue
        if (bottom < -CLIP_PAD || top > size.h + CLIP_PAD) continue
        if (Math.max(right - left, bottom - top) < MIN_SIZE) continue

        // A run of points all beyond the same side cannot reach the view: its ends stand for it.
        const near: number[] = []
        let run = 0
        let heldX = 0
        let heldY = 0
        let held = false
        for (let i = 0; i < ring.points.length; i += 2) {
            const x = origin.x + ring.points[i] * scale
            const y = origin.y + ring.points[i + 1] * scale
            const out = sidesOut(x, y, size.w, size.h)
            if (run & out) {
                run &= out
                heldX = x
                heldY = y
                held = true
                continue
            }
            if (held) near.push(heldX, heldY)
            held = false
            run = out
            const n = near.length
            if (
                n &&
                !out &&
                Math.abs(x - near[n - 2]) < MIN_GAP &&
                Math.abs(y - near[n - 1]) < MIN_GAP
            )
                continue
            near.push(x, y)
        }
        const cut = clip(near, size)
        if (cut.length < 6) continue
        for (let i = 0; i < cut.length; i += 2)
            d += (i ? 'L' : 'M') + tenth(cut[i]) + ' ' + tenth(cut[i + 1])
        d += 'Z'
    }
    return d
}
