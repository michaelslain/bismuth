// app/src/windowId.ts
// Per-window identity for tab/pane persistence.
//
// Tabs persist to localStorage, which is SHARED across every window of the same origin —
// browser windows at the same URL, and the desktop app's WebviewWindows all share one
// webview data store. With a single global key every window read and wrote the same blob,
// so opening a second window mirrored the first, and the two then clobbered each other on
// every tab change. Keying the blob by a stable per-window id makes each window's layout
// independent.
//
// The id comes from the `?w=<id>` query param, which is stamped onto every
// programmatically-opened window (see appWindow.ts `openAppWindow`). The primary /
// cold-launch window has no `?w=` and is treated as "main" — and "main" keeps using the
// historical `bismuth-tabs-v1` key, so an existing user's saved layout is preserved with no
// migration. Each opened window carries its `?w=` in its own URL, so reloading that window
// restores its own tabs.
//
// Pure given a search string (mirrors api.ts `resolveBase`), so the resolution + key
// derivation are unit-testable without a DOM.

export const MAIN_WINDOW_ID = 'main'
const TABS_KEY = 'bismuth-tabs-v1'

/** Resolve a window id from a `location.search` string. Absent/blank `?w=` → "main". */
export function windowIdFromSearch(search: string | undefined): string {
    try {
        const w = new URLSearchParams(search ?? '').get('w')
        if (w) return w
    } catch {
        // malformed search — fall through to main
    }
    return MAIN_WINDOW_ID
}

/** localStorage key for a window's tab/pane layout. The main window keeps the historical
 *  key (so existing saved layouts still load); other windows are namespaced by id. */
export function tabsStorageKey(windowId: string): string {
    return windowId === MAIN_WINDOW_ID ? TABS_KEY : `${TABS_KEY}:${windowId}`
}

/** localStorage key for a window's Reopen closed tab stack, named like its tabs key. */
export function closedTabsStorageKey(windowId: string): string {
    const key = 'bismuth-closed-tabs-v1'
    return windowId === MAIN_WINDOW_ID ? key : `${key}:${windowId}`
}

/** The window id a tabs key belongs to, or null for any other key. The inverse of tabsStorageKey. */
export function windowIdFromTabsKey(key: string): string | null {
    if (key === TABS_KEY) return MAIN_WINDOW_ID
    return key.startsWith(`${TABS_KEY}:`) ? key.slice(TABS_KEY.length + 1) : null
}

/** Ensure `url` carries a `?w=` window id, adding `id` only if one isn't already present.
 *  Pure — the (impure) id generation stays at the call site. `url` may be relative (e.g. the
 *  packaged app's `tauri://localhost/…` origin turned into a relative path by the caller) —
 *  pass `base` so it can be parsed; the result then stays relative (pathname + search) rather
 *  than resolving to an absolute URL. */
export function withWindowId(url: string, id: string, base?: string): string {
    try {
        const u = new URL(url)
        if (!u.searchParams.has('w')) u.searchParams.set('w', id)
        return u.toString()
    } catch {
        const u = new URL(url, base)
        if (!u.searchParams.has('w')) u.searchParams.set('w', id)
        return u.pathname + u.search
    }
}

/** This window's id, read from the live URL. "main" when there's no `?w=` (primary window). */
export function resolveWindowId(): string {
    return windowIdFromSearch(globalThis.location?.search)
}
