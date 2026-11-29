// app/src/palette/paletteNav.ts
// The keyboard-nav glue shared by the two palette surfaces — the Cmd+P command/file palette
// (PaletteModal.tsx) and the in-window Cmd+O switcher (SwitcherBar.tsx). Both wrap the same
// createMenuNav hook and need a stationary-pointer guard so a still cursor can't steal
// the keyboard selection. Extracted here so the two stay in lockstep.

// Hover must not steal the selection from the keyboard default until the cursor genuinely
// moves: the palette often opens (or scrolls during Up/Down nav) under a stationary pointer,
// and the browser fires mouseenter on whatever row sits beneath it. We bind the returned
// handler on mousemove — which doesn't fire on open or on wheel-scroll under a still cursor —
// and ignore events whose coordinates haven't changed, so the top result lingers until the
// user actually moves the mouse. Call the returned handler with the row index and event.
export function createPointerGuard(setActive: (i: number) => void) {
    let lastPointer: { x: number; y: number } | undefined
    return (i: number, e: MouseEvent) => {
        if (
            lastPointer &&
            lastPointer.x === e.clientX &&
            lastPointer.y === e.clientY
        )
            return
        lastPointer = { x: e.clientX, y: e.clientY }
        setActive(i)
    }
}
