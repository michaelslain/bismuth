// app/src/jot/menuRoom.ts
import { EDGE_GAP } from '../ui/popover/placeAnchored'

/** How much further the jot panel's window has to reach for a menu opened at `y` in the panel to show
 *  whole: `below` its foot for one that hangs down, or `over` its head for one that stands up. Both are
 *  0 when it fits. `height` is the menu's own, however little of it the window shows now, in whole pixels:
 *  the menu is placed by its exact height, so it gets one pixel more. */
export function menuRoom(o: { y: number; height: number; panelHeight: number }): { below: number; over: number } {
    const need = o.height + 1 + EDGE_GAP
    const below = Math.max(0, Math.ceil(o.y + need - o.panelHeight))
    return { below, over: below && Math.max(0, Math.ceil(need - o.y)) }
}
