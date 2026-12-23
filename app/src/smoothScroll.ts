// app/src/smoothScroll.ts
// Smooth scrolling for the whole app. Two things glide instead of jumping:
//   • a mouse-wheel notch, in whichever scroller the pointer is over (installSmoothWheel);
//   • the app's own jumps to a place: a heading, a find match, a PDF or book page (glideTo).
// A trackpad keeps the system's own scrolling, which already glides, and so do the keyboard's
// Page Down / Space / arrows in a plain scroller, which the engine animates itself. Motion off
// (the OS setting, or the `--motion-scale` token at 0) turns every glide into a jump, and a
// larger `--motion-scale` slows every glide by that factor.
//
// A person taking over ends a glide: a trackpad stroke, a press (the scrollbar, a selection),
// a key. A scroll some code writes mid-glide moves the glide along with it rather than ending it,
// since the editor shifts its scrollTop by itself while it measures lines. The pure half (classification, the easing) is smoothScrollModel.ts.

import {
    GLIDE_TAU_MS,
    classifyWheel,
    clamp,
    glideStart,
    glideStep,
    wheelPixels,
    type WheelHistory,
} from './smoothScrollModel'

type Point = { top?: number; left?: number }
type Target = Point | (() => Point | null)

type Glide = {
    target: Target
    /** What wheel notches have added to a target read every frame, in px down. */
    byTop: number
    top: number
    left: number
    /** What this glide last wrote, to tell its own scrolls from another writer's. */
    wroteTop: number
    wroteLeft: number
    raf: number
    last: number
    onDone?: () => void
}

const glides = new Map<Element, Glide>()

/** The `--motion-scale` token (docs/settings/tokens.md): 0 turns motion off, 2 runs it at half
 *  speed. 1 when the token is unset or unreadable. */
function motionScale(): number {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return 1
    const v = getComputedStyle(document.documentElement).getPropertyValue('--motion-scale').trim()
    const n = v === '' ? 1 : Number(v)
    return Number.isFinite(n) && n >= 0 ? n : 1
}

/** Is motion off: the OS's reduced-motion setting, or `--motion-scale: 0`? Every glide jumps then. */
export function prefersReducedMotion(): boolean {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
        return true
    return motionScale() === 0
}

const maxTop = (el: Element) => Math.max(0, el.scrollHeight - el.clientHeight)
const maxLeft = (el: Element) => Math.max(0, el.scrollWidth - el.clientWidth)

/** Is `el` moving under a glide right now? A component that reverts scrolls it did not make
 *  (holdScrollDuringDrag) asks this so it lets a gliding wheel through. */
export function isGliding(el: Element): boolean {
    return glides.has(el)
}

/** Where `el` is headed: a glide's target, or where it is. */
function pendingScroll(el: Element): { top: number; left: number } {
    const g = glides.get(el)
    return (g && destination(el, g)) ?? { top: el.scrollTop, left: el.scrollLeft }
}

/** End `el`'s glide where it is now. */
export function stopGlide(el: Element): void {
    const g = glides.get(el)
    if (!g) return
    cancelAnimationFrame(g.raf)
    glides.delete(el)
}

function resolve(el: Element, t: Target): { top: number; left: number } | null {
    const p = typeof t === 'function' ? t() : t
    if (!p) return null
    return {
        top: clamp(p.top ?? el.scrollTop, 0, maxTop(el)),
        left: clamp(p.left ?? el.scrollLeft, 0, maxLeft(el)),
    }
}

/** Where the glide `g` ends, or null when its target is gone. */
function destination(el: Element, g: Glide): { top: number; left: number } | null {
    try {
        const to = resolve(el, g.target)
        return to && { ...to, top: clamp(to.top + g.byTop, 0, maxTop(el)) }
    } catch {
        return null // a target that throws (an editor destroyed mid-glide)
    }
}

function frame(el: Element, now: number): void {
    const g = glides.get(el)
    if (!g) return
    g.raf = 0
    try {
        step(el, g, now)
    } catch (err) {
        // A target that throws (an editor destroyed mid-glide) ends its glide, rather than
        // leaving one that claims every later wheel over the element and never moves.
        glides.delete(el)
        console.error('smoothScroll: glide ended by an error', err)
    }
}

function schedule(el: Element, g: Glide): void {
    if (!g.raf) g.raf = requestAnimationFrame(t => frame(el, t))
}

function step(el: Element, g: Glide, now: number): void {
    // Something else moved it between frames: the editor keeping its view still while lines
    // above are measured, or the app placing it. The glide carries on from there, the rest of
    // its way unchanged: a notch still moves its full distance, and a jump still lands on its
    // line. A person taking over (trackpad, scrollbar, keys) ends it instead (installSmoothWheel).
    const shiftY = el.scrollTop - g.wroteTop
    const shiftX = el.scrollLeft - g.wroteLeft
    if (Math.abs(shiftY) > 1 || Math.abs(shiftX) > 1) {
        g.top += shiftY
        g.left += shiftX
        if (typeof g.target !== 'function')
            g.target = {
                top: g.target.top == null ? undefined : g.target.top + shiftY,
                left: g.target.left == null ? undefined : g.target.left + shiftX,
            }
    }
    const to = destination(el, g)
    if (!to) {
        glides.delete(el)
        return
    }
    const dt = now - g.last
    g.last = now
    const tau = GLIDE_TAU_MS * motionScale()
    const y = glideStep(g.top, to.top, dt, tau)
    const x = glideStep(g.left, to.left, dt, tau)
    g.top = y.pos
    g.left = x.pos
    if (el.scrollTop !== Math.round(y.pos)) el.scrollTop = y.pos
    if (el.scrollLeft !== Math.round(x.pos)) el.scrollLeft = x.pos
    g.wroteTop = el.scrollTop
    g.wroteLeft = el.scrollLeft
    if (y.done && x.done) {
        glides.delete(el)
        g.onDone?.()
        return
    }
    schedule(el, g)
}

/** Glide `el` to `target`: a point, or a function read every frame for a place whose position
 *  settles while the glide runs (an editor line measured as it renders). The function returns
 *  null to end the glide. A glide already running on `el` is retargeted, keeping its speed of
 *  approach. Reduced motion jumps instead. `onDone` runs once it arrives (or after the jump). */
export function glideTo(
    el: Element,
    target: Target,
    opts: { onDone?: () => void } = {},
): void {
    if (prefersReducedMotion()) {
        stopGlide(el)
        const to = resolve(el, target)
        if (to) {
            el.scrollTop = to.top
            el.scrollLeft = to.left
        }
        opts.onDone?.()
        return
    }
    const g = glides.get(el)
    if (g) {
        g.target = target
        g.byTop = 0
        // A notch over a page jump keeps the jump's own ending (its readout and anchor).
        if (opts.onDone) g.onDone = opts.onDone
        schedule(el, g)
        return
    }
    const now = performance.now()
    // A jump of many screens leaps most of the way and glides the last stretch.
    const to = resolve(el, target)
    if (to) {
        const top = glideStart(el.scrollTop, to.top, el.clientHeight * 2)
        const left = glideStart(el.scrollLeft, to.left, el.clientWidth * 2)
        if (top !== el.scrollTop) el.scrollTop = top
        if (left !== el.scrollLeft) el.scrollLeft = left
    }
    const fresh: Glide = {
        target,
        byTop: 0,
        top: el.scrollTop,
        left: el.scrollLeft,
        wroteTop: el.scrollTop,
        wroteLeft: el.scrollLeft,
        raf: 0,
        last: now - 1000 / 60, // the first frame moves a whole frame's worth
        onDone: opts.onDone,
    }
    glides.set(el, fresh)
    schedule(el, fresh)
}

/** Land `el`'s glide on its target now. A key press does this: the editor's Page Down reads the
 *  caret's place on screen, so a glide it cut short would shift the caret's row on every press. */
function finishGlide(el: Element): void {
    const g = glides.get(el)
    if (!g) return
    stopGlide(el)
    const to = destination(el, g)
    if (!to) return
    el.scrollTop = to.top
    el.scrollLeft = to.left
    g.onDone?.()
}

/** Glide `el` by a distance, added to wherever it is already headed. */
function glideBy(el: Element, dx: number, dy: number): void {
    const at = pendingScroll(el)
    const g = glides.get(el)
    // A jump whose place is read every frame stays on it, moved by the notch.
    if (g && typeof g.target === 'function' && dx === 0) {
        g.byTop += clamp(at.top + dy, 0, maxTop(el)) - at.top
        schedule(el, g)
        return
    }
    glideTo(el, {
        top: clamp(at.top + dy, 0, maxTop(el)),
        left: clamp(at.left + dx, 0, maxLeft(el)),
    })
}

const scrolls = (v: string) => v === 'auto' || v === 'scroll' || v === 'overlay'

function parentOf(el: Element): Element | null {
    if (el.parentElement) return el.parentElement
    const root = el.getRootNode()
    return root instanceof ShadowRoot ? root.host : null
}

/** The scroller a wheel moving by (dx, dy) scrolls, as the engine picks it: the nearest
 *  ancestor that scrolls on that axis and can still move that way. One at its end passes the
 *  wheel up only when its `overscroll-behavior` is `auto` (global.css sets `none` everywhere and
 *  re-enables it where a box must hand the wheel on). Null when nothing moves. */
function wheelScroller(
    start: Element | null,
    dx: number,
    dy: number,
): Element | null {
    const vertical = Math.abs(dy) >= Math.abs(dx)
    const d = vertical ? dy : dx
    if (d === 0) return null
    for (let el = start; el; el = parentOf(el)) {
        const doc = el === document.documentElement
        const cs = getComputedStyle(el)
        const overflow = vertical ? cs.overflowY : cs.overflowX
        const room = vertical
            ? el.scrollHeight - el.clientHeight
            : el.scrollWidth - el.clientWidth
        if (!(scrolls(overflow) || doc) || room <= 1) continue
        const at = pendingScroll(el)
        const pos = vertical ? at.top : at.left
        if (d > 0 ? pos < room - 0.5 : pos > 0.5) return el
        // Headed for its end but still on the way: it keeps the wheel (the glide clamps there)
        // rather than the engine jumping it or a parent starting early.
        if (glides.has(el)) return el
        const over = vertical ? cs.overscrollBehaviorY : cs.overscrollBehaviorX
        if (over !== 'auto') return null
    }
    return null
}

let history: WheelHistory = null

/** A mouse-wheel notch's movement in pixels, or null when the engine should keep the event: a
 *  trackpad (whose stroke also ends a glide under it), a zoom (Ctrl or ⌘ held, which a pinch
 *  also sets), an event a handler already claimed, or reduced motion. Call once per event. */
function notchPixels(e: WheelEvent): { dx: number; dy: number } | null {
    const kind = classifyWheel(e, history)
    history = { kind, at: e.timeStamp }
    if (kind !== 'notch') {
        if (glides.size && e.target instanceof Element)
            for (let el: Element | null = e.target; el; el = parentOf(el)) stopGlide(el)
        return null
    }
    // A non-cancelable event scrolls natively whatever a handler does: gliding it too doubles it.
    if (e.defaultPrevented || !e.cancelable || e.ctrlKey || e.metaKey || prefersReducedMotion())
        return null
    let { dx, dy } = wheelPixels(e, { width: innerWidth, height: innerHeight })
    // Shift turns a vertical wheel sideways (macOS already does so before the page sees it).
    if (e.shiftKey && dx === 0) [dx, dy] = [dy, 0]
    return { dx, dy }
}

function glideNotch(el: Element, e: WheelEvent, d: { dx: number; dy: number }): void {
    e.preventDefault()
    if (Math.abs(d.dy) >= Math.abs(d.dx)) glideBy(el, 0, d.dy)
    else glideBy(el, d.dx, 0)
}

/** Glide a mouse-wheel notch in the scroller under it, claiming the event. Returns false, and
 *  leaves the event to the engine, when it is no notch (notchPixels) or nothing under it can
 *  scroll that way. A component that stops a wheel's propagation, so the window never sees it,
 *  calls this itself. */
export function handleWheel(e: WheelEvent): boolean {
    const d = notchPixels(e)
    if (!d) return false
    const el = wheelScroller(e.target instanceof Element ? e.target : null, d.dx, d.dy)
    if (!el) return false
    glideNotch(el, e, d)
    return true
}

/** Glide a mouse-wheel notch in `el`, a scroller the event is not inside (an overlay forwarding
 *  its wheel). False when it is no notch: the caller scrolls by the event's deltas itself. */
export function handleWheelFor(el: Element, e: WheelEvent): boolean {
    const d = notchPixels(e)
    if (!d) return false
    glideNotch(el, e, d)
    return true
}

/** Glide every mouse-wheel notch in the document. Listens on the window after every element's
 *  own handlers, so one that claims the wheel (a canvas zoom) keeps it. Returns the uninstaller. */
export function installSmoothWheel(win: Window = window): () => void {
    const onWheel = (e: WheelEvent) => void handleWheel(e)
    // A press takes over from a glide where it is (a scrollbar drag, a selection). A key lands it
    // on its target first, so what the key does next starts from where the glide was going.
    const stopAll = () => {
        for (const el of [...glides.keys()]) stopGlide(el)
    }
    const finishAll = () => {
        for (const el of [...glides.keys()]) finishGlide(el)
    }
    win.addEventListener('wheel', onWheel, { passive: false })
    win.addEventListener('pointerdown', stopAll, true)
    win.addEventListener('keydown', finishAll, true)
    return () => {
        win.removeEventListener('wheel', onWheel)
        win.removeEventListener('pointerdown', stopAll, true)
        win.removeEventListener('keydown', finishAll, true)
    }
}
