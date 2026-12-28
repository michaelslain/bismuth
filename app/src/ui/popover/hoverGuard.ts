// app/src/ui/popover/hoverGuard.ts
//
// Tells a pointer that moves onto a row from a row that appears under a still pointer. The browser
// fires `mouseenter` for both, and a list that draws its rows again on every keystroke would hand its
// highlight to whatever row the mouse was left over.

type Spot = { x: number; y: number }

let pointer: Spot | undefined
if (typeof window !== 'undefined')
    window.addEventListener(
        'mousemove',
        e => {
            pointer = { x: e.clientX, y: e.clientY }
        },
        { capture: true, passive: true },
    )

const at = (spot: Spot | undefined, e: MouseEvent) => spot?.x === e.clientX && spot.y === e.clientY

export function createHoverGuard(onHover: (index: number) => void) {
    // The row that came to the pointer, and where the pointer was.
    let waiting: { index: number; spot: Spot } | undefined
    return {
        enter(index: number, e: MouseEvent) {
            // A row a script hovers (a story's play) has no real pointer to compare with.
            if (e.isTrusted && (!pointer || at(pointer, e))) {
                waiting = { index, spot: { x: e.clientX, y: e.clientY } }
                return
            }
            waiting = undefined
            onHover(index)
        },
        /** The pointer went on to a row that takes no highlight. */
        leave() {
            waiting = undefined
        },
        /** The pointer moved inside a row that came to it: now it is a hover. */
        move(e: MouseEvent) {
            if (!waiting || at(waiting.spot, e)) return
            const { index } = waiting
            waiting = undefined
            onHover(index)
        },
    }
}
