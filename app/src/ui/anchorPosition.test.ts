import { describe, expect, test } from 'bun:test'
import { computeAnchorRect } from './anchorPosition'

const VIEWPORT = { width: 400, height: 300 }

describe('computeAnchorRect', () => {
    test('placement below, fits: top under the anchor, left at anchor left', () => {
        const anchor = { top: 50, bottom: 70, left: 20, width: 100 } as DOMRect
        const result = computeAnchorRect(anchor, { width: 100, height: 40 }, VIEWPORT, 'below')
        expect(result).toEqual({ top: 76, left: 20, placement: 'below' })
    })

    test('flip-above: below has no room, above does', () => {
        // anchor near the bottom of a 300px-tall viewport — 260 + 6 + 60 > 294
        const anchor = { top: 240, bottom: 260, left: 20, width: 100 } as DOMRect
        const result = computeAnchorRect(anchor, { width: 100, height: 60 }, VIEWPORT, 'below')
        expect(result.placement).toBe('above')
        // top - gap - height = 240 - 6 - 60
        expect(result.top).toBe(174)
    })

    test('clamp-to-viewport: panel taller than the viewport clamps top to EDGE_GAP', () => {
        const anchor = { top: 10, bottom: 30, left: 20, width: 100 } as DOMRect
        const result = computeAnchorRect(anchor, { width: 100, height: 500 }, VIEWPORT, 'below')
        expect(result.top).toBe(6)
    })

    test('clamp horizontally: anchor near the right edge pulls the panel back inside', () => {
        const anchor = { top: 10, bottom: 30, left: 350, width: 100 } as DOMRect
        const result = computeAnchorRect(anchor, { width: 150, height: 40 }, VIEWPORT, 'below')
        expect(result.left).toBe(244)
    })

    test('placement above requested but no room above falls back to below', () => {
        const anchor = { top: 10, bottom: 30, left: 20, width: 100 } as DOMRect
        const result = computeAnchorRect(anchor, { width: 100, height: 40 }, VIEWPORT, 'above')
        expect(result.placement).toBe('below')
        expect(result.top).toBe(36)
    })

    test('neither fits: stays at the requested placement, clamped', () => {
        const anchor = { top: 140, bottom: 160, left: 20, width: 100 } as DOMRect
        const result = computeAnchorRect(anchor, { width: 100, height: 280 }, VIEWPORT, 'below')
        expect(result.placement).toBe('below')
        expect(result.top).toBe(14) // viewport.height(300) - panel.height(280) - EDGE_GAP(6)
    })

    test("align end: the panel's right edge meets the anchor's right edge, clamped", () => {
        const anchor = { top: 10, bottom: 30, left: 330, right: 350, width: 20 } as DOMRect
        const end = computeAnchorRect(anchor, { width: 150, height: 40 }, VIEWPORT, 'below', 4, 'end')
        expect(end.left).toBe(200)
        const start = computeAnchorRect(anchor, { width: 150, height: 40 }, VIEWPORT, 'below')
        expect(start.left).toBe(VIEWPORT.width - 150 - 6)
        const near = { top: 10, bottom: 30, left: 0, right: 20, width: 20 } as DOMRect
        expect(computeAnchorRect(near, { width: 150, height: 40 }, VIEWPORT, 'below', 4, 'end').left).toBe(6)
    })

    test('start-aligned panel with an anchor off the left edge floors left at EDGE_GAP', () => {
        const anchor = { top: 10, bottom: 30, left: -20, right: 10, width: 30 } as DOMRect
        expect(computeAnchorRect(anchor, { width: 100, height: 40 }, VIEWPORT, 'below').left).toBe(6)
    })

    test('below-fits panel with an anchor off the top edge floors top at EDGE_GAP', () => {
        const anchor = { top: -80, bottom: -60, left: 20, right: 120, width: 100 } as DOMRect
        expect(computeAnchorRect(anchor, { width: 100, height: 40 }, VIEWPORT, 'below').top).toBe(6)
    })
})
