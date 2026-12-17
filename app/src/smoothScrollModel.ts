// app/src/smoothScrollModel.ts
// The pure half of smooth scrolling (smoothScroll.ts holds the DOM half): which wheel events
// come from a notched mouse wheel, how far one moves, and one frame of a glide.

/** The time constant of a glide, in ms. A glide closes `1 - e^(-t/τ)` of the distance left
 *  after `t` ms. Fit to the engine's own keyboard glide: WKWebView's Page Down covered 90% of a
 *  360px page in 146ms and settled by 200ms, and `1 - e^(-146/63)` is 0.90. A wheel notch, a
 *  jump to a heading and Page Down therefore move at one pace. */
export const GLIDE_TAU_MS = 63

/** Below this many pixels from its target a glide snaps there and ends. */
export const GLIDE_DONE_PX = 0.5

/** Pixels per line for a `deltaMode` 1 (line) wheel event: WebKit's own line step
 *  (`Scrollbar::pixelsPerLineStep`), the distance a notch moves in the app's own engine. */
export const LINE_PX = 40

/** How long after a wheel event the next one still belongs to the same gesture (ms). Trackpad
 *  events arrive once a frame for the whole gesture and its momentum; a quick spin of a mouse
 *  wheel sends notches closer than this. */
export const STREAM_GAP_MS = 120

export type WheelKind = 'notch' | 'precise'

export type WheelSample = {
    deltaMode: number
    deltaX: number
    deltaY: number
    /** The legacy `wheelDeltaX`/`wheelDeltaY` (WebKit and Chromium): 120 per notch tick. */
    wheelDeltaX?: number
    wheelDeltaY?: number
    timeStamp: number
}

export type WheelHistory = { kind: WheelKind; at: number } | null

/** Is this wheel event a notch of a mouse wheel (glide it) or a trackpad's precise stream (leave
 *  it to the system)? A line- or page-mode event is a notch (Firefox). In WebKit and Chromium a
 *  notch carries a whole multiple of 120 in `wheelDelta`, while a trackpad's pixel deltas rarely
 *  land on one; a gesture keeps the kind it started with, so a trackpad stream that happens to hit
 *  a multiple is not taken over midway, and an accelerated wheel spin keeps gliding. */
export function classifyWheel(e: WheelSample, prev: WheelHistory): WheelKind {
    if (e.deltaMode !== 0) return 'notch'
    if (prev && e.timeStamp - prev.at >= 0 && e.timeStamp - prev.at < STREAM_GAP_MS)
        return prev.kind
    const wx = e.wheelDeltaX ?? 0
    const wy = e.wheelDeltaY ?? 0
    if (wx === 0 && wy === 0) return 'precise'
    return wx % 120 === 0 && wy % 120 === 0 ? 'notch' : 'precise'
}

/** A wheel event's movement in pixels, by its `deltaMode`. */
export function wheelPixels(
    e: Pick<WheelSample, 'deltaMode' | 'deltaX' | 'deltaY'>,
    page: { width: number; height: number },
): { dx: number; dy: number } {
    if (e.deltaMode === 2) return { dx: e.deltaX * page.width, dy: e.deltaY * page.height }
    const k = e.deltaMode === 1 ? LINE_PX : 1
    return { dx: e.deltaX * k, dy: e.deltaY * k }
}

/** One frame of a glide: where `pos` moves after `dtMs` toward `target`, and whether it arrived.
 *  `tauMs` is the time constant, GLIDE_TAU_MS scaled by the `--motion-scale` token. */
export function glideStep(
    pos: number,
    target: number,
    dtMs: number,
    tauMs: number = GLIDE_TAU_MS,
): { pos: number; done: boolean } {
    const left = target - pos
    if (Math.abs(left) <= GLIDE_DONE_PX) return { pos: target, done: true }
    const next = pos + left * (1 - Math.exp(-Math.max(0, dtMs) / Math.max(1, tauMs)))
    if (Math.abs(target - next) <= GLIDE_DONE_PX) return { pos: target, done: true }
    return { pos: next, done: false }
}

export const clamp = (v: number, lo: number, hi: number): number =>
    Math.min(hi, Math.max(lo, v))

/** Where a long glide starts: a jump further than `span` (about two screens) leaps to `span / 2`
 *  short of its target and glides only that last stretch, so the pages in between are never drawn. */
export function glideStart(from: number, to: number, span: number): number {
    if (span <= 0 || Math.abs(to - from) <= span) return from
    return to - Math.sign(to - from) * (span / 2)
}
