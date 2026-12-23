// Holding a scroll position while CodeMirror settles: its async line-height measure (block widgets,
// wrapping, a late font) can move the viewport a frame or two after the position was set.
import type { EditorView } from '@codemirror/view'

/** How many measure cycles or frames a position is re-asserted for. */
const PASSES = 6

/** Put `view`'s scrollTop back to `top` after each of the next measure cycles, while `alive()`. The
 *  write runs after CodeMirror's own scroll and before the paint, so nothing visibly moves. A
 *  position within `slack` pixels is left alone. */
export function holdScrollTop(
    view: Pick<EditorView, 'scrollDOM' | 'requestMeasure'>,
    top: number,
    alive: () => boolean,
    slack = 0,
): void {
    let cycles = 0
    const repin = (): void => {
        if (!alive()) return // buffer switched / view destroyed
        view.requestMeasure({
            read: () => null,
            write: () => {
                if (!alive()) return
                if (Math.abs(view.scrollDOM.scrollTop - top) > slack)
                    view.scrollDOM.scrollTop = top
                if (++cycles < PASSES) repin()
            },
        })
    }
    repin()
}

/** Run `act` on each of the next frames, while `alive()`: for a re-assert that dispatches, which a
 *  measure callback may not. */
export function overFrames(alive: () => boolean, act: () => void): void {
    let frames = 0
    const step = (): void => {
        if (!alive() || frames++ >= PASSES) return
        act()
        requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
}
