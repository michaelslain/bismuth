// app/src/pointerDrift.ts
// Telling a click from a drag: a press and its release count as a click while the pointer has stayed
// within CLICK_SLOP of where it went down.

/** How far, in px, the pointer may drift between press and release and still be a click. */
export const CLICK_SLOP = 4

type Point = { clientX: number; clientY: number }

export function driftedFrom(start: Point, now: Point): boolean {
    return (
        Math.hypot(now.clientX - start.clientX, now.clientY - start.clientY) >
        CLICK_SLOP
    )
}
