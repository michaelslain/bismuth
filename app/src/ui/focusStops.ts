// DOM helpers for a tab scope: the elements Tab cycles through and which one comes next.
// No framework imports, so the pure parts are unit-testable.
import { isTabKey } from './widgetKeys'

const FOCUSABLE = [
    'a[href]',
    'button',
    'input',
    'select',
    'textarea',
    'summary',
    '[contenteditable]:not([contenteditable="false"])',
    '[tabindex]',
].join(',')

/** Focusable, visible, not disabled, tabindex !== -1 elements under root, in DOM order.
 *  Includes contenteditable and [tabindex="0"]. */
export function tabStopsIn(root: Element): HTMLElement[] {
    const out: HTMLElement[] = []
    for (const el of root.querySelectorAll<HTMLElement>(FOCUSABLE)) {
        if (el.tabIndex < 0) continue
        if ((el as HTMLButtonElement).disabled) continue
        if (el instanceof HTMLInputElement && el.type === 'hidden') continue
        if (el.closest('[inert]')) continue
        if (el.getClientRects().length === 0) continue
        if (getComputedStyle(el).visibility === 'hidden') continue
        out.push(el)
    }
    return out
}

/** The stop after (or before, back=true) `current`, wrapping; first/last when current is not in
 *  the list; null for an empty list. */
export function nextStop<T>(
    stops: readonly T[],
    current: T | null,
    back: boolean,
): T | null {
    if (stops.length === 0) return null
    const at = current === null ? -1 : stops.indexOf(current)
    if (at < 0) return back ? stops[stops.length - 1]! : stops[0]!
    const next = (at + (back ? -1 : 1) + stops.length) % stops.length
    return stops[next]!
}

/** True for a plain Tab / Shift+Tab: no ctrl, meta or alt, not defaultPrevented, not composing. */
export function isPlainTab(
    e: Pick<
        KeyboardEvent,
        | 'key'
        | 'keyCode'
        | 'ctrlKey'
        | 'metaKey'
        | 'altKey'
        | 'defaultPrevented'
        | 'isComposing'
    >,
): boolean {
    return (
        isTabKey(e) &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.defaultPrevented &&
        !e.isComposing &&
        e.keyCode !== 229
    )
}
