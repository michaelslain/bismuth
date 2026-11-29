// app/src/ui/anchorPosition.ts
// Pure positioning math for AnchoredPopover.tsx — no `window`/DOM reads in here, which is what
// makes it unit-testable headlessly (Solid components can't be mounted under this repo's test
// runner). Vertical twin of ui/popover/placeAnchored.ts's placeBelowOrAbove, extended with a
// resolved placement (so the caller can flip its own visual treatment) and horizontal clamping,
// which Select/DateFieldEditor never needed (their lists always sit flush with the trigger's left
// edge and are narrower than the viewport).

import { EDGE_GAP, placeBelowOrAbove, placeRightOrLeft } from './popover/placeAnchored'

export type AnchorRect = { top: number; left: number; placement: 'below' | 'above' }

/** Where a `panel` of the given size should sit relative to `anchor`, inside `viewport`.
 *  `placement` is the PREFERRED side; it flips only when that side has no room and the other
 *  does. When neither side fits, the preferred side wins and the result is clamped EDGE_GAP
 *  inside the viewport (a panel taller than the viewport pins to the top edge). Horizontal
 *  position always starts at the anchor's left edge (`align: 'end'`: the panel's right edge meets
 *  the anchor's right edge), is floored at EDGE_GAP on the left and top, and is clamped EDGE_GAP
 *  inside the viewport's width on the right: it never flips to the other side of the anchor. */
export function computeAnchorRect(
    anchor: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'width'>,
    panel: { width: number; height: number },
    viewport: { width: number; height: number },
    placement: 'below' | 'above' = 'below',
    gap = EDGE_GAP,
    align: 'start' | 'end' = 'start',
): AnchorRect {
    const fitsBelow = anchor.bottom + gap + panel.height <= viewport.height - EDGE_GAP
    const fitsAbove = anchor.top - gap - panel.height >= EDGE_GAP

    let resolved: 'below' | 'above' = placement
    if (placement === 'below' && !fitsBelow && fitsAbove) resolved = 'above'
    else if (placement === 'above' && !fitsAbove && fitsBelow) resolved = 'below'

    const aboveTop = anchor.top - gap - panel.height
    const top = Math.max(
        EDGE_GAP,
        resolved === 'below'
            ? placeBelowOrAbove({
                  y: anchor.bottom + gap,
                  h: panel.height,
                  viewportH: viewport.height,
                  flipFrom: anchor.top,
                  gap,
              })
            : Math.min(aboveTop, viewport.height - panel.height - EDGE_GAP),
    )

    // flipFrom is set to the no-op flip target so the panel clamps instead of flipping sides.
    const left = Math.max(
        EDGE_GAP,
        align === 'end'
            ? placeRightOrLeft({
                  x: anchor.right,
                  w: panel.width,
                  viewportW: viewport.width,
                  flipFrom: anchor.right - panel.width,
                  align,
              })
            : placeRightOrLeft({
                  x: anchor.left,
                  w: panel.width,
                  viewportW: viewport.width,
                  flipFrom: anchor.left + panel.width,
              }),
    )

    return { top, left, placement: resolved }
}
