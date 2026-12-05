// app/src/bases/createPageWindow.ts
// Tracks which window of a page picture (`el`, the page's box) is in view inside the scroller it
// sits in, so only that part is painted at full density (pageWindow.ts has the maths). The scroller
// is the nearest `[data-page-scroll]` (the flipped pages' stage) or `[data-side-by-side]`; with
// neither the window of the screen stands in. Updates once a frame at most.
import { createSignal, onCleanup, type Accessor } from 'solid-js'
import { visibleOf, windowFor, WINDOW_MAX_PX, type Rect } from './pageWindow'

/** Pages this much of the scroller away still get their window, so a scroll finds them drawn. A
 *  page in view takes its window from what is in view only, so the look-ahead never widens it. */
const AHEAD = 0.25

export type PageWindow = {
    /** The part to paint in CSS px of the box, or undefined while the page is out of view. */
    win: Accessor<Rect | undefined>
    /** The page box in CSS px. */
    box: Accessor<{ w: number; h: number }>
}

const same = (a: Rect | undefined, b: Rect | undefined) =>
    a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

export default function createPageWindow(el: HTMLElement): PageWindow {
    const [win, setWin] = createSignal<Rect | undefined>(undefined, { equals: same })
    const [box, setBox] = createSignal({ w: 0, h: 0 }, { equals: (a, b) => a.w === b.w && a.h === b.h })
    const clipEl = el.closest<HTMLElement>('[data-page-scroll], [data-side-by-side]')
    let current: Rect | undefined
    let lastBox = { w: 0, h: 0 }
    let raf: number | undefined

    const measure = () => {
        raf = undefined
        const r = el.getBoundingClientRect()
        const size = { w: r.width, h: r.height }
        const c = clipEl ? clipEl.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
        // a page whose box changed (a zoom) starts over: the old window is in the old box's px
        if (size.w !== lastBox.w || size.h !== lastBox.h) current = undefined
        lastBox = size
        setBox(size)
        const near: Rect = {
            x: c.left - c.width * AHEAD,
            y: c.top - c.height * AHEAD,
            w: c.width * (1 + 2 * AHEAD),
            h: c.height * (1 + 2 * AHEAD),
        }
        const page = { x: r.left, y: r.top, w: r.width, h: r.height }
        const seen =
            size.w > 0 && size.h > 0
                ? (visibleOf(page, { x: c.left, y: c.top, w: c.width, h: c.height }) ?? visibleOf(page, near))
                : undefined
        const maxSide = WINDOW_MAX_PX / (window.devicePixelRatio || 1)
        current = seen ? windowFor(seen, size, current, maxSide) : undefined
        setWin(current)
    }
    const schedule = () => {
        if (raf === undefined) raf = requestAnimationFrame(measure)
    }
    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    if (clipEl) ro.observe(clipEl)
    const target: HTMLElement | Window = clipEl ?? window
    target.addEventListener('scroll', schedule, { passive: true })
    if (!clipEl) window.addEventListener('resize', schedule)
    onCleanup(() => {
        ro.disconnect()
        target.removeEventListener('scroll', schedule)
        window.removeEventListener('resize', schedule)
        if (raf !== undefined) cancelAnimationFrame(raf)
    })
    measure()
    return { win, box }
}
