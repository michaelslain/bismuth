// app/src/nativeDrop.ts
// Bridges Tauri v2's NATIVE OS file drag-drop into a DOM CustomEvent the surfaces can hit-test.
//
// Why this exists: a browser `drop` DataTransfer only exposes a file's BASENAME, never its real
// on-disk path (browser security). Tauri's native drag-drop handler is the only source of real
// absolute paths — but it's a window-level all-or-nothing handler that, when enabled (lib.rs no
// longer calls `.disable_drag_drop_handler()`), SUPPRESSES the webview's HTML5 `drop` event for
// EXTERNAL OS files. Internal drags are POINTER drags (`app/src/dnd/viewDrag.ts`) or block-reorder
// drags, never OS file drops, so they keep working untouched.
//
// We forward every native drag event as a `bismuth-native-drag` CustomEvent carrying the dropped
// paths + the cursor position in page CSS px — converted HERE, once, by nativeDragScale (see
// nativeDropRouting.ts for why the raw position's units differ per engine), so consumers hit-test
// `d.x`/`d.y` directly and never correct it again. Each surface (Terminal, Editor) listens and
// handles the drop only when the cursor is over its own element — so the terminal inserts the real
// path at the prompt, and the editor copies+embeds the real file, without round-tripping bytes
// through the vault. In a plain browser build (no Tauri) this is a no-op and the existing HTML5
// drop handlers remain the path.

import { isTauri } from './platform'
import { isWindowsPlatform } from './platform'
import { nativeDragScale, nativeDragUnits } from './nativeDropRouting'
import { recordError } from './recordError'

/** A forwarded native drag event. `x`/`y` are page CSS px (already scaled by the bridge), so
 *  `elementFromPoint` / `getBoundingClientRect` containment tests work directly. `paths` is
 *  populated only on `enter`/`drop`. */
export type NativeDragDetail = {
    type: 'enter' | 'over' | 'drop' | 'leave'
    paths: string[]
    x: number
    y: number
}

// Tauri's DragDropEvent payload, typed loosely so we don't couple to a specific @tauri-apps/api
// minor (the union's exact field set has shifted across 2.x). `leave` carries no position/paths.
type DropPayload = {
    type: 'enter' | 'over' | 'drop' | 'leave'
    paths?: string[]
    position?: { x: number; y: number }
}

// ── Shared routing / classification helpers (pure, unit-tested in nativeDrop.test.ts) ─────────
// A native drop is a WINDOW-level event; EVERY surface (chat / editor / terminal) receives it and
// must decide whether the drop belongs to IT. These pure helpers make that routing decision testable
// in isolation, so "which pane claims the drop at (x,y)" is verified without a DOM.

/** The minimal rect the drop hit-test needs (satisfied by a DOMRect / getBoundingClientRect()). */
export type DropRect = {
    left: number
    right: number
    top: number
    bottom: number
    width: number
    height: number
}

/** The pane-routing decision for a forwarded native drop: does the cursor (already in CSS px) fall
 *  inside `rect`? Each surface calls this with its OWN element's rect, so exactly the pane under the
 *  cursor claims the drop. A hidden (display:none) pane has a 0×0 rect at the viewport origin, and a
 *  drop is forwarded at (0,0) when Tauri reports no position — treat a 0×0 rect as NEVER-inside so
 *  such a drop can't hit every backgrounded pane at once. */
export function pointInDropRect(rect: DropRect, x: number, y: number): boolean {
    if (rect.width === 0 && rect.height === 0) return false
    return (
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    )
}

// A native drop hands over a filesystem PATH, never a MIME type, so every surface classifies by
// file extension. That classifier used to live here as `imageMimeFromPath`, duplicating a
// narrower/wider allowlist in each of the four intake surfaces — the reason a dragged HEIC or PDF
// silently vanished. It now lives in `fileIntake.ts` alongside the clipboard file-URL parser, so
// drop and paste route identically. Nothing in this file classifies files any more; it only
// forwards the native event.

let installed = false
let unlisten: (() => void) | undefined
let unlistenResize: (() => void) | undefined
// The raw→CSS multiplier, measured at install and re-measured on every drag `enter`, window
// resize and `drop` (an IPC round-trip, so `over` — which fires continuously — reads the cache).
let scale = 1

async function measureScale(): Promise<number> {
    try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window')
        const w = getCurrentWindow()
        const [size, scaleFactor] = await Promise.all([
            w.innerSize(),
            w.scaleFactor(),
        ])
        scale = nativeDragScale({
            units: nativeDragUnits(isWindowsPlatform()),
            cssInnerWidth: window.innerWidth,
            physicalInnerWidth: size.width,
            scaleFactor,
            dpr: window.devicePixelRatio || 1,
        })
    } catch {
        // Keep the last good scale — a failed measurement mustn't move every drop.
    }
    return scale
}

/** Subscribe to Tauri's native drag-drop and re-broadcast as `bismuth-native-drag`. Idempotent;
 *  a no-op outside Tauri. Safe to call once at app startup. */
export async function installNativeDrop(): Promise<void> {
    if (installed || !isTauri()) return
    installed = true
    const onResize = () => void measureScale()
    window.addEventListener('resize', onResize)
    unlistenResize = () => window.removeEventListener('resize', onResize)
    void measureScale()
    try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview')
        unlisten = await getCurrentWebview().onDragDropEvent(event => {
            const p = event.payload as unknown as DropPayload
            const type = p?.type
            if (
                type !== 'enter' &&
                type !== 'over' &&
                type !== 'drop' &&
                type !== 'leave'
            )
                return
            const hasPos =
                !!p.position &&
                typeof p.position.x === 'number' &&
                typeof p.position.y === 'number'
            // Runtime shape guard: the @tauri-apps/api DragDropEvent union has drifted across 2.x and we
            // read it through a loose cast, so validate before trusting it. A `drop` MUST carry a paths
            // array AND a valid position — if a future version changes the shape, degrade to "no native
            // drop" rather than dispatching a drop routed to the viewport corner (0,0).
            if (type === 'drop' && (!Array.isArray(p.paths) || !hasPos)) return
            const dispatch = (f: number) =>
                window.dispatchEvent(
                    new CustomEvent<NativeDragDetail>('bismuth-native-drag', {
                        detail: {
                            type,
                            paths: type === 'drop' ? p.paths! : [],
                            x: hasPos ? p.position!.x * f : 0,
                            y: hasPos ? p.position!.y * f : 0,
                        },
                    }),
                )
            // A drop is where a wrong point costs a file in the wrong place, so it waits for a fresh
            // measurement; the hover events use the cached one.
            if (type === 'drop') {
                void measureScale().then(dispatch)
                return
            }
            if (type === 'enter') void measureScale()
            dispatch(scale)
        })
    } catch (e) {
        // A missing capability / API surface mustn't crash startup — the HTML5 fallback still works.
        installed = false
        unlistenResize?.()
        console.error('native drag-drop wiring failed', e)
        recordError('native drag-drop wiring failed', e)
    }
}

/** Tear down the native drag-drop subscription (e.g. HMR). Rarely needed; the listener lives for
 *  the window's lifetime in normal use. */
export function uninstallNativeDrop(): void {
    unlisten?.()
    unlisten = undefined
    unlistenResize?.()
    unlistenResize = undefined
    installed = false
}
