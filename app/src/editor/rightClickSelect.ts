// app/src/editor/rightClickSelect.ts
// A right-click opens a menu for what is selected, and selects nothing itself.

/** WebKit-safe suppression of the right-click word-select (#43). Chromium selects the word under
 *  the pointer as the DEFAULT ACTION of a right mousedown, cancelable with `preventDefault()` on
 *  that mousedown — which is what the prior fix did. WebKit/Safari does NOT honor that: its
 *  select-word-on-right-click fires regardless of the mousedown default, driven by the `selectstart`
 *  step of the gesture. So in the packaged app (Tauri WKWebView = Safari) a right-click still
 *  highlighted a word AND opened the menu.
 *
 *  This closes the gap two ways for the duration of the right-button press:
 *    1. a CAPTURE-phase `selectstart` guard that `preventDefault()`s — cancels WebKit's NEW
 *       word-selection before it starts (the primary, engine-agnostic mechanism);
 *    2. belt-and-suspenders for any engine/version that selects without a cancelable `selectstart`:
 *       SAVE the selection present at press time and RESTORE it when the gesture ends.
 *  An EXISTING selection is preserved; a right-click with no prior selection ends with none (any new
 *  word-select is undone). Returns a `finalize()` the caller runs on `contextmenu` / `mouseup` to
 *  remove the guard and restore. Touches only the document + Selection (no widget state), so it's
 *  unit-testable headlessly — a dispatched `selectstart` proves the WebKit path even where the DOM
 *  engine (happy-dom) never word-selects on its own. */
export function suppressRightClickWordSelect(el: HTMLElement): () => void {
    const doc = el.ownerDocument
    const win =
        doc.defaultView ?? (typeof window !== 'undefined' ? window : null)
    const sel = win?.getSelection?.() ?? null
    const saved =
        sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null
    const onSelectStart = (ev: Event): void => {
        ev.preventDefault()
    }
    doc.addEventListener('selectstart', onSelectStart, true)
    let done = false
    return (): void => {
        if (done) return
        done = true
        doc.removeEventListener('selectstart', onSelectStart, true)
        const s = win?.getSelection?.() ?? null
        if (!s) return
        // Restore the pre-press selection (an existing one survives), or clear a new word-select.
        if (saved) {
            s.removeAllRanges()
            s.addRange(saved)
        } else s.removeAllRanges()
    }
}
