// app/src/editor/glideScroll.ts
// The editor's half of smooth scrolling (smoothScroll.ts): a scroll that PLACES a position
// (CodeMirror's `scrollIntoView` with `y: 'start' | 'center' | 'end'`: going to a heading, a find
// match, an AI passage, Page Up / Page Down) glides there instead of jumping. A scroll that only
// keeps the caret on screen (`y: 'nearest'`, as typing and arrow keys ask) stays instant, and so
// do position snapshots, which restore where a reader was.
//
// A placing scroll that must land at once (opening a note at a heading, holding the reader's
// line through an outside rewrite) rides with `instantScroll.of(null)` in its transaction.

import { EditorView } from '@codemirror/view'
import { StateEffect, type Extension } from '@codemirror/state'
import { glideTo, prefersReducedMotion, stopGlide } from '../smoothScroll'
import { placeInNote } from './columnHost'
import { columnsIn } from './columnsDoc'
import { overFrames } from './holdScroll'

/** Put in a transaction whose `scrollIntoView` must land at once instead of gliding. */
export const instantScroll = StateEffect.define<null>()

// Set by a transaction carrying instantScroll and taken by its scroll. A transaction with the
// effect but no scroll leaves it set for the next placing scroll, which then also jumps: harmless,
// since every such transaction in the app scrolls.
const instantNext = new WeakSet<EditorView>()

type Placement = {
    y: string
    yMargin: number
}

/** The scrollTop that places `[anchor, head]` the way `t` asks, read from the editor's current
 *  geometry, so a glide re-reads it every frame while lines below get measured. A position in a side
 *  by side column is read from that column's editor: to the note's own it is only the block's top. */
function placedTop(
    view: EditorView,
    range: { anchor: number; head: number },
    t: Placement,
): number | null {
    if (!view.dom.isConnected) return null
    const sd = view.scrollDOM
    const len = view.state.doc.length
    const head = Math.min(range.head, len)
    const anchor = Math.min(range.anchor, len)
    const box = sd.getBoundingClientRect()
    const blockOf = (pos: number): { top: number; bottom: number } => {
        const at = placeInNote(view, pos)
        const b = at.view.lineBlockAt(at.pos)
        const top = b.top + at.view.documentTop - box.top + sd.scrollTop
        return { top, bottom: top + b.height }
    }
    const rectOf = (pos: number): { top: number; bottom: number } => {
        const at = placeInNote(view, pos)
        const c = at.view.coordsAtPos(at.pos, pos === head && head > anchor ? -1 : 1)
        if (c) return { top: c.top - box.top + sd.scrollTop, bottom: c.bottom - box.top + sd.scrollTop }
        return blockOf(pos)
    }
    let r = rectOf(head)
    if (anchor !== head) {
        const o = rectOf(anchor)
        r = { top: Math.min(r.top, o.top), bottom: Math.max(r.bottom, o.bottom) }
    }
    const h = sd.clientHeight
    if (h <= 0) return null
    // What covers the editor's edges (a sticky bar), as CodeMirror's own scroll leaves room for.
    let coverTop = 0
    let coverBottom = 0
    for (const f of view.state.facet(EditorView.scrollMargins)) {
        const m = f(view)
        coverTop = Math.max(coverTop, m?.top ?? 0)
        coverBottom = Math.max(coverBottom, m?.bottom ?? 0)
    }
    const margin = Math.max(-h, Math.min(h, t.yMargin))
    if (t.y === 'center') return (r.top + r.bottom) / 2 - (h + coverTop - coverBottom) / 2
    if (t.y === 'end') return r.bottom - h + margin + coverBottom
    // A position placed at the top brings its whole line in: a heading's glyphs sit well below
    // the top of its line box, and placing by the glyphs cut the line's top off.
    return Math.min(r.top, blockOf(Math.min(anchor, head)).top) - margin - coverTop
}

/** Does placing `pos` need more than a vertical move: a sideways scroll to a column off screen
 *  (wrapping off), or room for an on-screen keyboard (iPad)? CodeMirror's own scroll does those. */
function needsNative(view: EditorView, pos: number): boolean {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null
    if (vv && vv.height < window.innerHeight - 1) return true
    const sd = view.scrollDOM
    if (sd.scrollWidth <= sd.clientWidth + 1) return false
    const c = view.coordsAtPos(Math.min(pos, view.state.doc.length))
    if (!c) return false
    const box = sd.getBoundingClientRect()
    const gutter = view.dom.querySelector('.cm-gutters')?.getBoundingClientRect().width ?? 0
    return c.left < box.left + gutter || c.right > box.left + sd.clientWidth
}

/** The extension that makes placing scrolls glide. Part of every editor's shared base. */
export const glideScroll: Extension = [
    EditorView.updateListener.of(u => {
        if (u.transactions.some(tr => tr.effects.some(e => e.is(instantScroll))))
            instantNext.add(u.view)
    }),
    EditorView.scrollHandler.of((view, range, options) => {
        const t = options as unknown as Placement
        const instant = instantNext.has(view)
        instantNext.delete(view)
        const sd = view.scrollDOM
        // An editor that grows with its text scrolls an ancestor, which CodeMirror finds itself.
        const scrolls = sd.scrollHeight > sd.clientHeight + 1
        const from = { anchor: range.anchor, head: range.head }
        const place = () => placedTop(view, from, t)
        const atOnce = instant || prefersReducedMotion()
        const inColumns = columnsIn(view.state.doc).some(s => range.head >= s.from && range.head <= s.to)
        if (atOnce && inColumns && t.y !== 'nearest' && scrolls) {
            stopGlide(sd)
            const { doc } = view.state
            const put = () => {
                const top = place()
                if (top != null) sd.scrollTop = top
            }
            put()
            // the block may only be drawn, and its lines measured, once it is on screen
            overFrames(() => view.dom.isConnected && view.state.doc === doc, put)
            return true
        }
        if (
            atOnce ||
            t.y === 'nearest' ||
            !scrolls ||
            needsNative(view, range.head)
        ) {
            stopGlide(view.scrollDOM)
            return false
        }
        glideTo(view.scrollDOM, () => {
            const top = place()
            return top == null ? null : { top }
        })
        return true
    }),
]
