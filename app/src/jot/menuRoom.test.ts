import { expect, test } from 'bun:test'
import { EDGE_GAP, placeBelowOrAbove } from '../ui/popover/placeAnchored'
import { menuRoom } from './menuRoom'

const PANEL = 79
// The menu is measured in whole pixels and placed by its exact height.
const height = 170.4
const measured = Math.round(height)

test('the menu hangs whole from where it was opened', () => {
    for (const y of [12, 45, 50.5, 78]) {
        const viewportH = PANEL + menuRoom({ y, height: measured, panelHeight: PANEL }).below
        expect(placeBelowOrAbove({ y, h: height, viewportH, gap: 4 })).toBe(y)
        // global.css caps a menu at the window less a gap on each side
        expect(height).toBeLessThanOrEqual(viewportH - 2 * EDGE_GAP)
    }
})

test('in a window grown upwards the menu ends where it was opened', () => {
    for (const y of [12, 45, 50.5, 70]) {
        const { over } = menuRoom({ y, height: measured, panelHeight: PANEL })
        const at = y + over
        expect(placeBelowOrAbove({ y: at, h: height, viewportH: PANEL + over, gap: 4 })).toBeCloseTo(at - height, 6)
    }
})

test('a menu that fits needs no room', () => {
    expect(menuRoom({ y: 10, height: 40, panelHeight: PANEL })).toEqual({ below: 0, over: 0 })
})
