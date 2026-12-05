// app/src/bases/book/anchorPageZoom.ts
// Keeps the page point under the pointer (or the middle of the view, for a button) where it was
// across a zoom of the reader's pages: `apply()` writes the zoom, the pages re-lay out at once, and
// the scroller moves by however far the point under the pointer went. A page is any
// `[data-zoom-box]` (the flipped pages' open book) or `[data-page-image]` (a side by side picture).
// Plain TS, DOM only.

export function anchorPageZoom(scroller: HTMLElement | null, apply: () => void, x?: number, y?: number): void {
    if (!scroller) return apply()
    const r = scroller.getBoundingClientRect()
    const px = x ?? r.left + scroller.clientWidth / 2
    const py = y ?? r.top + scroller.clientHeight / 2
    // the page under the point, else the one nearest it up or down
    let best: HTMLElement | undefined
    let bestGap = Infinity
    for (const el of scroller.querySelectorAll<HTMLElement>('[data-zoom-box], [data-page-image]')) {
        const b = el.getBoundingClientRect()
        if (b.width <= 0 || b.height <= 0) continue
        const gap = py < b.top ? b.top - py : py > b.bottom ? py - b.bottom : 0
        if (gap < bestGap) {
            best = el
            bestGap = gap
        }
    }
    if (!best) return apply()
    const b = best.getBoundingClientRect()
    const fx = (px - b.left) / b.width
    const fy = (py - b.top) / b.height
    apply()
    if (!best.isConnected) return
    const n = best.getBoundingClientRect()
    scroller.scrollLeft += n.left + fx * n.width - px
    scroller.scrollTop += n.top + fy * n.height - py
}
