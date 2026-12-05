// app/src/closedSession.ts
// Persisted "recently closed windows" for Reopen Closed Tab (Cmd+Shift+T).
//
// Every window persists its layout under its own key (windowId.ts), and the main window restores
// its key on every launch. A second window's layout has nobody to restore it once that window
// closes, since a new window always gets a new id. So when Reopen Closed Tab has nothing left in
// this window's own stack, App first moves the layouts of windows that are no longer open onto
// this stack, oldest first (adoptClosedWindows), then pops the newest one worth reopening.
// localStorage is shared across every window of the origin and survives a relaunch.
//
// Values are serializeTabs() blobs (panes.ts); this module only reads their `savedAt` stamp.

import { readArray, writeCache } from './viewCache'
import {
    MAIN_WINDOW_ID,
    closedTabsStorageKey,
    windowIdFromTabsKey,
} from './windowId'

const KEY = 'bismuth-closed-sessions-v1'
const CAP = 10

/** Pure stack push with a cap (oldest dropped). Exported for unit testing. */
export function pushSession(
    stack: string[],
    item: string,
    cap = CAP,
): string[] {
    const next = [...stack, item]
    return next.length > cap ? next.slice(next.length - cap) : next
}

const read = (): string[] =>
    readArray(KEY, (x): x is string => typeof x === 'string')

// a blocked/full store just means reopen-across-windows isn't available this run
const write = (stack: string[]): void => writeCache(KEY, stack)

/** Stash a closed window's serialized tab layout (most-recent last). */
export function pushClosedSession(serializedTabs: string): void {
    write(pushSession(read(), serializedTabs))
}

/** Pop the newest closed window layout `keep` accepts, or null if there is none. Layouts `keep`
 *  rejects on the way (nothing worth reopening) are dropped from the stack. */
export function popClosedSession(
    keep: (blob: string) => boolean = () => true,
): string | null {
    const stack = read()
    let found: string | null = null
    while (stack.length > 0) {
        const last = stack.pop()!
        if (keep(last)) {
            found = last
            break
        }
    }
    write(stack)
    return found
}

/** When a layout blob was saved (its `savedAt`), 0 when unstamped or unreadable. */
export function savedAtOf(blob: string): number {
    try {
        const at = (JSON.parse(blob) as { savedAt?: unknown }).savedAt
        return typeof at === 'number' ? at : 0
    } catch {
        return 0
    }
}

export type StoredLayout = { windowId: string; key: string; blob: string }

/** The layouts of second windows that are no longer open, oldest first. The main window is never
 *  one: it restores its own layout on every launch. Pure over the stored key/value pairs. */
export function closedWindowLayouts(
    entries: ReadonlyArray<readonly [string, string]>,
    open: ReadonlySet<string>,
): StoredLayout[] {
    const out: StoredLayout[] = []
    for (const [key, blob] of entries) {
        const windowId = windowIdFromTabsKey(key)
        if (!windowId || windowId === MAIN_WINDOW_ID || open.has(windowId))
            continue
        out.push({ windowId, key, blob })
    }
    return out.sort((x, y) => savedAtOf(x.blob) - savedAtOf(y.blob))
}

function storedEntries(): [string, string][] {
    const out: [string, string][] = []
    try {
        if (typeof localStorage === 'undefined') return out
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i)
            if (key === null || windowIdFromTabsKey(key) === null) continue
            const blob = localStorage.getItem(key)
            if (blob !== null) out.push([key, blob])
        }
    } catch {
        // storage unavailable: nothing to adopt
    }
    return out
}

/** Move every closed second window's layout onto the reopen stack (the ones `keep` accepts) and
 *  clear its keys. `open` is the set of window ids still open. Returns how many were adopted. */
export function adoptClosedWindows(
    open: ReadonlySet<string>,
    keep: (blob: string) => boolean,
): number {
    let adopted = 0
    for (const w of closedWindowLayouts(storedEntries(), open)) {
        if (keep(w.blob)) {
            pushClosedSession(w.blob)
            adopted++
        }
        try {
            localStorage.removeItem(w.key)
            localStorage.removeItem(closedTabsStorageKey(w.windowId))
        } catch {
            // blocked store: the layout is read again next time and stays harmless
        }
    }
    return adopted
}
