// bench/readme/webp.ts — an animated WebP out of filmed frames, with no tool to install.
//
// Each frame is stored as the one rectangle that changed since the last, so a clip of an app, where most of
// the window stands still, stays small. The canvas library core already uses encodes the pixels; this file
// finds the rectangles and writes the RIFF container around them
// (https://developers.google.com/speed/webp/docs/riff_container).

export type Rect = { x: number; y: number; w: number; h: number }
export type AnimFrame = Rect & { ms: number; webp: Uint8Array }

/** Colour steps a pixel may drift before it counts as changed: JPEG capture noise stays under it. */
const TOLERANCE = 6

/** The smallest rectangle holding every pixel that differs between two RGBA images of width `w`, or null
 *  when none does. Its corner is even, as the container stores half of it. */
export function changedRect(a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number): Rect | null {
    const wa = new Uint32Array(a.buffer, a.byteOffset, w * h)
    const wb = new Uint32Array(b.buffer, b.byteOffset, w * h)
    const differs = (i: number) => {
        if (wa[i] === wb[i]) return false
        const p = i * 4
        return Math.abs(a[p]! - b[p]!) > TOLERANCE || Math.abs(a[p + 1]! - b[p + 1]!) > TOLERANCE || Math.abs(a[p + 2]! - b[p + 2]!) > TOLERANCE
    }
    let top = -1
    let bottom = -1
    let left = w
    let right = -1
    for (let y = 0; y < h; y++) {
        const row = y * w
        let x = 0
        while (x < w && !differs(row + x)) x++
        if (x === w) continue
        if (top < 0) top = y
        bottom = y
        if (x < left) left = x
        let r = w - 1
        while (r > right && !differs(row + r)) r--
        if (r > right) right = r
    }
    if (top < 0) return null
    const x = left & ~1
    const y = top & ~1
    return { x, y, w: right - x + 1, h: bottom - y + 1 }
}

const u24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255]
const u32 = (n: number) => [...u24(n), (n >>> 24) & 255]
const ascii = (s: string) => [...s].map(c => c.charCodeAt(0))

const chunk = (id: string, ...parts: ArrayLike<number>[]): Uint8Array => {
    const size = parts.reduce((n, p) => n + p.length, 0)
    const out = new Uint8Array(8 + size + (size & 1))
    out.set(ascii(id), 0)
    out.set(u32(size), 4)
    let at = 8
    for (const p of parts) {
        out.set(p, at)
        at += p.length
    }
    return out
}

/** The image chunks (ALPH, VP8, VP8L) of a still WebP, without its file header. */
export function imageChunks(webp: Uint8Array): Uint8Array[] {
    const view = new DataView(webp.buffer, webp.byteOffset, webp.byteLength)
    const out: Uint8Array[] = []
    for (let at = 12; at + 8 <= webp.length; ) {
        const id = String.fromCharCode(...webp.subarray(at, at + 4))
        const size = view.getUint32(at + 4, true)
        const end = at + 8 + size + (size & 1)
        if (id === 'ALPH' || id === 'VP8 ' || id === 'VP8L') out.push(webp.subarray(at, end))
        at = end
    }
    if (!out.length) throw new Error('not a WebP image: it holds no pixels')
    return out
}

/** A looping animated WebP of `width` by `height`. Each frame is drawn over what the ones before left. */
export function animatedWebp(width: number, height: number, frames: AnimFrame[]): Uint8Array {
    const ANIMATION = 0x02
    const NO_BLEND = 0x02
    const body = [
        chunk('VP8X', [ANIMATION, 0, 0, 0], u24(width - 1), u24(height - 1)),
        chunk('ANIM', [0, 0, 0, 255], [0, 0]),
        ...frames.map(f =>
            chunk('ANMF', u24(f.x / 2), u24(f.y / 2), u24(f.w - 1), u24(f.h - 1), u24(Math.round(f.ms)), [NO_BLEND], ...imageChunks(f.webp))),
    ]
    const size = body.reduce((n, c) => n + c.length, 4)
    const out = new Uint8Array(8 + size)
    out.set(ascii('RIFF'), 0)
    out.set(u32(size), 4)
    out.set(ascii('WEBP'), 8)
    let at = 12
    for (const c of body) {
        out.set(c, at)
        at += c.length
    }
    return out
}

/** Copy one rectangle of an RGBA image of width `w` onto another of the same size. */
export function copyRect(from: Uint8ClampedArray, to: Uint8ClampedArray, w: number, r: Rect) {
    for (let y = r.y; y < r.y + r.h; y++) {
        const at = (y * w + r.x) * 4
        to.set(from.subarray(at, at + r.w * 4), at)
    }
}

/** The rectangle with a margin of `by` pixels, kept inside the image. JPEG noise reaches a block past what
 *  moved, too faint to count as changed, and without the margin it stays behind as an outline. */
export function grow(r: Rect, by: number, w: number, h: number): Rect {
    const x = Math.max(0, r.x - by)
    const y = Math.max(0, r.y - by)
    return { x, y, w: Math.min(w, r.x + r.w + by) - x, h: Math.min(h, r.y + r.h + by) - y }
}
