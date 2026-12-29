// app/src/Terminal.tsx
// Mounts an xterm.js terminal and connects it to the backend WebSocket PTY.
import { onMount, onCleanup, createEffect, createMemo, createSignal } from 'solid-js'
import { Terminal as Xterm, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { backoffDelay } from './debounce'
import { DEFAULTS, settings } from './settings'
import { lookOf, resolveAppearance } from './themes'
import { themeEpoch } from './themeEpoch'
import { customThemeOverrides } from './customThemes'
import { socketUrl } from './api'
import { clearTerminalStart, terminalStart } from './terminalStart'
import { uploadDroppedFile } from './terminalDrop'
import { pointInDropRect, type NativeDragDetail } from './nativeDrop'
import { ansiColors, ensureContrast } from './terminalAnsi'
import { terminalLineHeight } from './terminalMetrics'
import { terminalLinkHandler, terminalWebLinkActivate } from './terminalLinks'
import { openExternalUrl } from './appWindow'
import DropCue from './ui/DropCue'

// --- ANSI palette, DERIVED from the live theme tokens (never hand-authored) -------------
// xterm.js wants 16 named colors: terminalAnsi.ts's ansiColors maps them onto the theme's tokens, so
// every theme colours its terminal for free and a token edit moves the terminal with it.

// Resolve a CSS custom property against the app root. tokens.ts values are literal
// colors, so this is a plain read.
function cssVar(name: string): string {
    return getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .trim()
}

// color-mix() can't be read back off a custom property directly — resolve it through a
// throwaway probe element (computed style always returns a concrete color).
function mixToward(color: string, toward: string, pct = 70): string {
    const el = document.createElement('span')
    el.style.color = `color-mix(in srgb, ${color} ${pct}%, ${toward})`
    document.body.appendChild(el)
    const out = getComputedStyle(el).color
    el.remove()
    return out
}

// Parse a resolved CSS color ("rgb(r, g, b)" or "#rrggbb") into 0-255 components — only
// needed to seed the 256-color extendedAnsi ramp below.
function toRgbTuple(color: string): { r: number; g: number; b: number } {
    if (color.startsWith('#')) {
        const n = parseInt(color.slice(1), 16)
        return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
    }
    const m = color.match(/[\d.]+/g)
    return m && m.length >= 3
        ? { r: Math.round(+m[0]), g: Math.round(+m[1]), b: Math.round(+m[2]) }
        : { r: 128, g: 128, b: 128 }
}

// Build the 240-entry extendedAnsi array (slots 16-255) tinted toward the derived ANSI
// base hues, so 256-color escapes (many prompts/TUIs use them) still read in-scope
// instead of falling back to xterm's stock ramp. Preserves the RGB cube's own
// brightness/contrast — just pulls each cell's hue toward the nearest derived anchor.
function buildExtendedAnsi(
    anchors: { r: number; g: number; b: number }[],
): string[] {
    const stops = [0, 95, 135, 175, 215, 255]
    const out: string[] = []

    const closest = (r: number, g: number, b: number) => {
        let best = anchors[0],
            bestD = Infinity
        for (const p of anchors) {
            const d = (p.r - r) ** 2 + (p.g - g) ** 2 + (p.b - b) ** 2
            if (d < bestD) {
                bestD = d
                best = p
            }
        }
        return best
    }
    const mix = (a: number, b: number, t: number) =>
        Math.round(a * (1 - t) + b * t)
    const hex = (r: number, g: number, b: number) =>
        '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')

    // 6×6×6 RGB cube (slots 16-231 → array indices 0-215).
    for (let r6 = 0; r6 < 6; r6++) {
        for (let g6 = 0; g6 < 6; g6++) {
            for (let b6 = 0; b6 < 6; b6++) {
                const r = stops[r6],
                    g = stops[g6],
                    b = stops[b6]
                const c = closest(r, g, b)
                // 25% original, 75% anchor tint.
                out.push(
                    hex(
                        mix(r, c.r, 0.75),
                        mix(g, c.g, 0.75),
                        mix(b, c.b, 0.75),
                    ),
                )
            }
        }
    }
    // Grayscale (slots 232-255 → array indices 216-239). Tint slightly toward the
    // average anchor color so it doesn't feel disjoint.
    const avg = anchors.reduce(
        (a, p) => ({
            r: a.r + p.r / anchors.length,
            g: a.g + p.g / anchors.length,
            b: a.b + p.b / anchors.length,
        }),
        { r: 0, g: 0, b: 0 },
    )
    for (let i = 0; i < 24; i++) {
        const v = 8 + 10 * i
        out.push(
            hex(
                mix(v, Math.round(avg.r), 0.5),
                mix(v, Math.round(avg.g), 0.5),
                mix(v, Math.round(avg.b), 0.5),
            ),
        )
    }
    return out
}

// Module-scope single-entry cache — extendedAnsi is 240 entries and only needs
// recomputing when the derived base hues actually change (theme switch), not per render.
let _extendedAnsiKey = ''
let _extendedAnsiResult: string[] = []
function cachedExtendedAnsi(baseHex: string[]): string[] {
    const key = baseHex.join(',')
    if (key !== _extendedAnsiKey) {
        _extendedAnsiKey = key
        _extendedAnsiResult = buildExtendedAnsi(baseHex.map(toRgbTuple))
    }
    return _extendedAnsiResult
}

// Build xterm's ITheme straight from the live custom properties. Called at mount AND
// re-called by TerminalTab's createEffect on every theme/font change, so a scope switch
// moves the terminal with everything else — nothing here is hand-picked per scope.
function buildTerminalTheme(): ITheme {
    const termBg = cssVar('--term-bg')
    const termFg = cssVar('--term-fg')
    const ansi = ansiColors(name => (name === '--term-bg' ? terminalGround() : cssVar(name)))
    return {
        // the colour stays in it when clear: inverse text is written in it
        background: terminalClear() ? clearOf(termBg) : termBg,
        foreground: termFg,
        // Native cursor stays fully invisible — .xterm-custom-cursor (global.css's `Terminal.css` section) draws the
        // actual caret, since xterm's native cursor can't CSS-transition between cells.
        // cursorAccent = the terminal's ink keeps the underlying character in its normal color.
        cursor: 'rgba(0,0,0,0)',
        cursorAccent: termFg,
        // The app-wide --selection tint (accent 38%), resolved to a concrete colour for xterm.
        selectionBackground: mixToward(terminalAccent(), 'transparent', 38),
        ...ansi,
        extendedAnsi: cachedExtendedAnsi([
            ansi.red,
            ansi.green,
            ansi.yellow,
            ansi.blue,
            ansi.magenta,
            ansi.cyan,
        ]),
    }
}

/** `color` at no opacity, its channels kept. */
function clearOf(color: string): string {
    const { r, g, b } = toRgbTuple(color)
    return `rgba(${r}, ${g}, ${b}, 0)`
}

/** The window is see-through and the terminal's ground with it (core/src/theme/seeThrough.ts). */
const terminalClear = (): boolean => cssVar('--clear-term') !== ''

/** The ground its letters must read on: over a see-through one, the worst the desktop makes of it. */
const terminalGround = (): string => cssVar('--clear-term-worst') || cssVar('--term-bg')

/** The tokens the terminal is drawn from: its colours, face, letter size and row. */
const THEME_VARS = [
    '--clear-term-worst',
    '--term-bg',
    '--term-fg',
    '--danger',
    '--green',
    '--gold',
    '--blue',
    '--violet',
    '--faint',
    '--accent',
    '--ui-font-stack',
    '--code-font-size',
    '--row-h',
    '--prose-line-height',
]

// The accent as it reads on the terminal's ground: a light theme's is a deep ink, and the terminal is
// dark. 3:1 is the floor for a mark that is not text.
function terminalAccent(): string {
    return ensureContrast(cssVar('--accent'), cssVar('--term-fg'), terminalGround(), 3)
}

// Resolve the terminal's font family from the UI face in force, the theme's or the person's own
// (appearance.uiFont → --ui-font-stack), keeping the Nerd Font icon fallbacks many
// shell prompts/TUIs rely on (a plain face swap wouldn't carry those).
function resolvedFontFamily(): string {
    const stack = cssVar('--ui-font-stack')
    const primary = stack.split(',')[0]?.trim() || "'Chivo Mono'"
    return `${primary}, 'FiraCode Nerd Font', 'Symbols Nerd Font', 'MesloLGS NF', 'JetBrainsMono Nerd Font', ui-monospace, 'Menlo', monospace`
}

/** Waits for the family's first face: xterm measures its cell when the option is set, so a face that
 *  arrives later would be typed on the fallback's cell. */
async function loadFace(fontFamily: string): Promise<void> {
    const primary = fontFamily.split(',')[0]?.trim() || "'Chivo Mono'"
    try {
        await document.fonts.load(`13px ${primary}`)
    } catch {
        /* font load failed; we'll render with fallback */
    }
}

// Fix 3: Hoist TextEncoder to module scope — avoids a per-keystroke allocation.
const enc = new TextEncoder()

// --- Drag-and-drop file paths into the terminal -----------------------------------

// POSIX shell-quote a path: paths made only of safe characters paste as-is (readable);
// anything with a space/special is single-quoted (embedded quotes escaped) so it stays
// a single shell argument.
function shellQuote(p: string): string {
    if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(p)) return p
    return "'" + p.replace(/'/g, "'\\''") + "'"
}

// True if a drag carries something we can turn into a path. Read from `types` (the only
// dataTransfer field readable during dragover; getData is blocked there).
function dragHasPath(e: DragEvent): boolean {
    const t = e.dataTransfer?.types
    return !!t && (t.includes('Files') || t.includes('text/uri-list'))
}

// Extract droppable paths. Reads dataTransfer SYNCHRONOUSLY (valid only during the event)
// before any await — including snapshotting `dt.files` into a real array up front, since the
// FileList is detached the moment the event handler returns and the first `await` below would
// otherwise read it too late. Sources, in priority order: OS file: URIs, then a browser/OS file
// drop (B20: upload the bytes into the vault and use the absolute path, since the File object
// exposes only a basename, not a real path). An in-app tree drag is a POINTER drag
// (dnd/viewDrag.ts), not an HTML5 DataTransfer drag, so it never reaches this handler at all.
async function pathsFromDrop(e: DragEvent): Promise<string[]> {
    const dt = e.dataTransfer
    if (!dt) return []
    // Snapshot the FileList synchronously, before any await invalidates dataTransfer.
    const files = dt.files ? [...dt.files] : []
    const uriList = dt.getData('text/uri-list')
    if (uriList) {
        const paths = uriList
            .split(/\r?\n/)
            .filter(l => l && !l.startsWith('#') && l.startsWith('file:'))
            .map(u => {
                try {
                    return decodeURIComponent(new URL(u).pathname)
                } catch {
                    return ''
                }
            })
            .filter(Boolean)
        if (paths.length) return paths
    }
    // OS/browser file drop: the File exposes no real filesystem path, so upload each one's
    // bytes into the vault and hand back the absolute path it landed at.
    if (files.length) {
        const folder = settings.attachments?.folder ?? 'attachments'
        const uploaded = await Promise.all(
            files.map(f => uploadDroppedFile(f, folder)),
        )
        return uploaded.filter(Boolean)
    }
    return []
}

// WebSocket frame builders for the PTY protocol.
// stdin frame: 0x00 prefix + raw bytes.
function stdinFrame(bytes: Uint8Array): Uint8Array {
    const frame = new Uint8Array(1 + bytes.length)
    frame[0] = 0x00
    frame.set(bytes, 1)
    return frame
}
// resize frame: 0x01 prefix + cols, rows as little-endian uint16s.
function resizeFrame(cols: number, rows: number): Uint8Array {
    const frame = new Uint8Array(5)
    const view = new DataView(frame.buffer)
    frame[0] = 0x01
    view.setUint16(1, cols, true)
    view.setUint16(3, rows, true)
    return frame
}

export function TerminalTab(props: {
    id: string
    active: () => boolean
    onExit?: () => void
}) {
    let container!: HTMLDivElement
    // Drop-affordance ring state. A signal (not a raw `container.classList.toggle`) so the
    // JSX `classList` prop below drives the DOM declaratively — Solid's own equality check on
    // the signal already skips redundant writes when a high-frequency native `over` stream
    // reports the same state twice, same guarantee the old hand-rolled dedupe gave.
    const [dropActive, setDropActive] = createSignal(false)
    // Fix 1: Declare mutable refs at component scope so the top-level createEffect
    // can close over them without being nested inside onMount.
    let fit: FitAddon | undefined
    let ws: WebSocket | undefined
    let term: Xterm | undefined
    // Timestamp (performance.now) of the most recent successful ws open — used to tell
    // a real "shell exited after use" (close the tab) from a shell that died instantly
    // on spawn (keep the tab so the startup error stays readable).
    let lastOpenAt = 0
    // B8/B20: Hoist the remaining post-await resources to component scope so the
    // synchronous onCleanup (registered before the font-load await) can tear them
    // down even if the tab is closed mid-await.
    let ro: ResizeObserver | undefined
    let cursorEl: HTMLDivElement | undefined
    let downHandler: ((e: MouseEvent) => void) | undefined
    let upHandler: ((e: MouseEvent) => void) | undefined
    // Drag-and-drop file handlers (added in onMount, removed on cleanup).
    let dragOverHandler: ((e: DragEvent) => void) | undefined
    let dragLeaveHandler: ((e: DragEvent) => void) | undefined
    let dropHandler: ((e: DragEvent) => void) | undefined
    // Tauri native OS-file drop (window-level event; removed on cleanup).
    let nativeDragHandler: ((e: Event) => void) | undefined
    // Paths dropped before the PTY socket finished opening. Flushed once, on the first successful
    // open — without this, a drop during the startup window shows the ring and then silently does
    // nothing. Cleared as it flushes, so a later RECONNECT does not re-paste a stale drop.
    let pendingDropPaths: string[] = []
    // Reconnection state — exponential backoff, cleared on successful open.
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let reconnectAttempt = 0
    // rAF handle for debounced resize — collapses bursts during divider drag.
    let resizeRafId = 0
    // Whether the viewport is "following" the bottom of the output. True while the
    // terminal is pinned to the latest line; flips to false only when the user
    // deliberately scrolls up into the scrollback (and back to true when they return
    // to the bottom). We use it to keep the viewport pinned on new output even while
    // the tab is hidden (display:none) — xterm suspends its own auto-scroll then, so a
    // terminal you leave running on another tab would otherwise be stuck at a stale
    // scroll position when you come back.
    let following = true

    // Cached cursor-overlay geometry. The custom cursor div is repositioned on every
    // xterm render (onRender fires per output frame), so reading layout there forced a
    // synchronous reflow each frame — with several terminals streaming at once (e.g.
    // animating Claude TUIs) that thrashed layout and made the whole app sluggish. The
    // cell size + rows-element offset only change on resize, so compute them once per
    // fit/resize and have updateCursor read these cached values (no layout reads).
    let cellW = 0,
        cellH = 0,
        rowOffX = 0,
        rowOffY = 0
    // Cache the rows element to avoid a querySelector per render; re-query lazily if
    // xterm swaps it out (reflow / addon reset) so the cursor keeps tracking the grid.
    let rowsEl: HTMLElement | null = null
    const getRowsEl = (): HTMLElement | null => {
        if (!rowsEl || !rowsEl.isConnected)
            rowsEl = container?.querySelector(
                '.xterm-rows',
            ) as HTMLElement | null
        return rowsEl
    }
    // The grid's box for the cursor overlay. The GPU renderer (a full-screen program, see
    // syncRenderer) draws to a canvas with no .xterm-rows, but .xterm-screen is cols × rows cells
    // under either renderer.
    const getGridEl = (): HTMLElement | null =>
        getRowsEl() ??
        (container?.querySelector('.xterm-screen') as HTMLElement | null)
    // Recompute the cached geometry from the live grid. Called only on fit/resize/focus,
    // NOT per render. This is the only place that reads layout for the cursor overlay.
    const recomputeCursorMetrics = (): void => {
        const rows = getGridEl()
        if (!term || !rows || !container) return
        const cRect = container.getBoundingClientRect()
        const rRect = rows.getBoundingClientRect()
        rowOffX = rRect.left - cRect.left
        rowOffY = rRect.top - cRect.top
        if (term.cols > 0) cellW = rRect.width / term.cols
        if (term.rows > 0) cellH = rRect.height / term.rows
    }

    // THE TERMINAL'S TEXT IS A NOTE'S CODE: --code-font-size on a --prose-row line, read back as px
    // from the host's computed style (global.css's Terminal section sets both), so the grid follows
    // appearance.editorFontSize / monoScale / proseFont and editor.lineHeight with every other
    // surface. xterm's `lineHeight` is a multiplier of its OWN measured glyph height, not of the
    // font size, so the multiplier that yields the row is derived from the grid it actually drew at
    // lineHeight 1.
    const applyTextMetrics = (): void => {
        if (!term || !container) return
        const cs = getComputedStyle(container)
        const fontSize = parseFloat(cs.fontSize)
        // A theme on its own cell types a terminal row on the app's row, not on a note's line, until
        // the person asks for a line height of their own.
        const onRows =
            !!lookOf(settings.appearance.theme).sizes?.['row-h'] &&
            settings.editor.lineHeight === DEFAULTS.editor.lineHeight
        const row = parseFloat(onRows ? cssVar('--row-h') : cs.lineHeight)
        if (!(fontSize > 0) || !(row > 0)) return
        term.options.fontSize = fontSize
        term.options.lineHeight = 1
        const glyphRow = getRowsEl()?.firstElementChild?.getBoundingClientRect().height ?? 0
        // A full-screen program (opencode, vim) keeps the font's own row: see terminalMetrics.ts.
        // xterm refuses a multiplier under 1, so a face taller than the row keeps its own height
        const lh = Math.max(
            1,
            terminalLineHeight(row, glyphRow, term.buffer.active.type === 'alternate'),
        )
        if (lh !== 1) term.options.lineHeight = lh
        fit?.fit()
        sendResize()
        recomputeCursorMetrics()
    }

    // A full-screen program (opencode, vim) draws logos and panels from block and box glyphs. The
    // DOM renderer draws them from the font, which leaves a seam around every cell; the GPU renderer
    // draws them as solid cell-filling shapes. It is loaded only while the alternate screen is up,
    // so a shell prompt costs no GPU context, and on context loss (the browser caps how many live
    // at once) or no WebGL at all the terminal stays on the DOM renderer.
    let webgl: WebglAddon | undefined
    const syncRenderer = (): void => {
        if (!term) return
        const alternate = term.buffer.active.type === 'alternate'
        if (alternate && !webgl) {
            try {
                const addon = new WebglAddon()
                addon.onContextLoss(() => {
                    addon.dispose()
                    if (webgl === addon) webgl = undefined
                })
                term.loadAddon(addon)
                webgl = addon
            } catch {
                webgl = undefined
            }
        } else if (!alternate && webgl) {
            webgl.dispose()
            webgl = undefined
        }
        rowsEl = null
    }

    const sendResize = () => {
        if (!ws || ws.readyState !== WebSocket.OPEN || !term) return
        ws.send(resizeFrame(term.cols, term.rows))
    }

    // Fix 1: createEffect at component top level — properly owned by the component's
    // reactive context and auto-disposed on cleanup. Inside onMount it would be
    // unowned and never collected.
    createEffect(() => {
        if (!props.active()) return
        if (!term) return // onMount hasn't completed yet — skip silently
        queueMicrotask(() => {
            try {
                fit?.fit()
                sendResize()
                recomputeCursorMetrics()
                // Re-show: if the user was following the bottom, snap to the latest output
                // that streamed in while the tab was hidden (xterm's viewport refresh was
                // suspended under display:none, so the scroll position can be stale).
                if (following) term?.scrollToBottom()
                term?.focus()
            } catch {
                /* ignore during teardown */
            }
        })
    })

    // Moves when a projection of the settings changes something the terminal is drawn from.
    const themeKey = createMemo(() => {
        themeEpoch()
        return THEME_VARS.map(cssVar).join('|')
    })

    const restyle = async (): Promise<void> => {
        if (!term) return
        await loadFace(resolvedFontFamily())
        try {
            // read again: a second switch can land while the face loads
            term.options.fontFamily = resolvedFontFamily()
            if (term.options.allowTransparency !== terminalClear()) {
                term.options.allowTransparency = terminalClear()
                // the canvas of a full-screen program is made opaque or not once
                webgl?.dispose()
                webgl = undefined
                syncRenderer()
            }
            term.options.theme = buildTerminalTheme()
            if (cursorEl) cursorEl.style.background = terminalAccent()
            applyTextMetrics()
            recomputeCursorMetrics()
        } catch {
            /* ignore during teardown */
        }
    }

    // Re-derive the ANSI theme, face and row on every theme or font change, not only at mount — a
    // switch in .settings must move the running terminal with it. Also owned by the component's
    // reactive context so it auto-disposes on cleanup.
    createEffect(() => {
        themeKey() // track: the theme's colours, face and sizes, once they are on :root
        settings.appearance.theme // track
        settings.appearance.uiFont // track
        // track: the four leaves --code-font-size and --prose-row are computed from
        settings.appearance.editorFontSize
        settings.appearance.monoScale
        settings.appearance.proseFont
        settings.editor.lineHeight
        resolveAppearance(settings.appearance) // track custom-theme edits under an unchanged name
        void Object.values(settings.appearance.tokens ?? {}) // track every token value: a token edit repaints the xterm theme
        customThemeOverrides() // track: so does a theme file's non-colour override
        if (!term) return // onMount hasn't completed yet — skip silently
        // restyle reads CSS vars, so defer until App.tsx's projection effect has run.
        queueMicrotask(() => void restyle())
    })

    onMount(async () => {
        // B8/B20: Register cleanup synchronously, BEFORE the font-load await. onMount
        // is async, so if the tab is closed while `document.fonts.load(...)` is still
        // pending, the component's owner is disposed before we'd otherwise reach the
        // onCleanup at the end of the body — Solid only runs cleanups registered while
        // the owner is alive. By registering here (synchronously, while the owner is
        // still alive) and closing over the component-scoped refs, we guarantee that
        // whatever has been created so far gets torn down. `disposed` lets the
        // post-await body bail out so it doesn't create resources after teardown.
        let disposed = false
        // Hoisted so the synchronous cleanup below can reference them without hitting
        // a temporal-dead-zone error if it runs during the await (they stay undefined).
        let renderSub: { dispose: () => void } | undefined
        let cursorMoveSub: { dispose: () => void } | undefined
        let scrollSub: { dispose: () => void } | undefined
        let dataListener: { dispose: () => void } | undefined
        onCleanup(() => {
            disposed = true
            clearTimeout(reconnectTimer)
            cancelAnimationFrame(resizeRafId)
            try {
                ro?.disconnect()
            } catch {}
            try {
                dataListener?.dispose()
            } catch {}
            try {
                renderSub?.dispose()
            } catch {}
            try {
                cursorMoveSub?.dispose()
            } catch {}
            try {
                scrollSub?.dispose()
            } catch {}
            try {
                cursorEl?.remove()
            } catch {}
            if (downHandler)
                try {
                    container.removeEventListener('mousedown', downHandler)
                } catch {}
            if (upHandler)
                try {
                    container.removeEventListener('mouseup', upHandler)
                } catch {}
            if (dragOverHandler)
                try {
                    container.removeEventListener('dragover', dragOverHandler)
                } catch {}
            if (dragLeaveHandler)
                try {
                    container.removeEventListener('dragleave', dragLeaveHandler)
                } catch {}
            if (dropHandler)
                try {
                    container.removeEventListener('drop', dropHandler)
                } catch {}
            if (nativeDragHandler)
                try {
                    window.removeEventListener(
                        'bismuth-native-drag',
                        nativeDragHandler,
                    )
                } catch {}
            // Close with code 1000 so the backend treats this as an intentional teardown
            // and kills the PTY immediately (vs. keeping it alive for reattach on a drop).
            try {
                ws?.close(1000, 'dispose')
            } catch {}
            try {
                term?.dispose()
            } catch {}
        })

        // Attached BEFORE the font-load await below, deliberately. onMount is async, and these
        // used to be bound only after it resolved — which left a real window after opening a
        // terminal where a dragged file produced no ring and inserted nothing. Nothing here
        // touches `term` or `ws` unguarded, so binding early is safe; a drop that lands before
        // the PTY socket opens is buffered by insertPathsAtPrompt and flushed on open.
        //
        // #55: single-source the drop affordance so the two transports (HTML5 + native) never fight over
        // the class. `setDropActive` (declared at component scope, above) is the ONE place either
        // transport touches the ring's state — it drives the JSX `classList` prop rather than writing
        // to the DOM here. Both the drop and leave paths always drive it back to false, so the ring
        // can't get stuck on.
        // Insert the shell-quoted path(s) at the prompt, with a trailing space so the next path/arg (or a
        // command typed after) stays separated. Shared by both transports so a drop pastes IDENTICALLY
        // whichever way it arrived. Buffers instead of dropping if the PTY socket isn't open yet — see
        // pendingDropPaths — since attach now happens before the socket exists at all.
        const insertPathsAtPrompt = (paths: string[]): void => {
            if (!paths.length) return
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                pendingDropPaths.push(...paths)
                return
            }
            ws.send(
                stdinFrame(enc.encode(paths.map(shellQuote).join(' ') + ' ')),
            )
            term?.focus()
        }

        // Drag a file (from the file tree, or the OS) onto the terminal → insert its path at
        // the prompt. stopPropagation so the host pane doesn't also treat it as a drop-to-split.
        dragOverHandler = (e: DragEvent) => {
            if (!dragHasPath(e)) return
            e.preventDefault() // allow the drop
            e.stopPropagation()
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
            setDropActive(true)
        }
        dragLeaveHandler = (e: DragEvent) => {
            // Ignore leaves into a child element — only clear when the cursor exits the host.
            if (e.relatedTarget && container.contains(e.relatedTarget as Node))
                return
            setDropActive(false)
        }
        dropHandler = (e: DragEvent) => {
            if (!dragHasPath(e)) return
            e.preventDefault()
            e.stopPropagation()
            setDropActive(false)
            void pathsFromDrop(e).then(insertPathsAtPrompt)
        }
        container.addEventListener('dragover', dragOverHandler)
        container.addEventListener('dragleave', dragLeaveHandler)
        container.addEventListener('drop', dropHandler)

        // Tauri native OS file drop: nativeDrop.ts forwards real absolute paths + cursor position as a
        // window-level `bismuth-native-drag` event (the HTML5 drop above only sees a basename under
        // Tauri). Insert the real path(s) at the prompt — like a native terminal — when the cursor is
        // over THIS terminal. No-op in the browser (the event never fires there). Coexists with the
        // HTML5 handlers, which still serve the browser build and internal file-tree drags. Routes via
        // the SHARED pointInDropRect predicate (unit-tested), so which terminal claims a drop is decided
        // by the same logic the chat + editor panes use — a hidden pane's 0×0 rect is never inside.
        nativeDragHandler = (e: Event) => {
            const d = (e as CustomEvent<NativeDragDetail>).detail
            if (!d) return
            const inside = pointInDropRect(
                container.getBoundingClientRect(),
                d.x,
                d.y,
            )
            if (d.type === 'drop') {
                setDropActive(false)
                if (!inside) return
                insertPathsAtPrompt(d.paths)
            } else if (d.type === 'leave') {
                setDropActive(false)
            } else {
                // enter / over: show the drop affordance only while the cursor is over this terminal.
                setDropActive(inside)
            }
        }
        window.addEventListener('bismuth-native-drag', nativeDragHandler)

        // xterm.js measures font metrics at construction time. If the active face hasn't
        // loaded yet, the grid is sized for the fallback font and characters drift out of
        // their cells. Wait for the actual (user-chosen) face to be ready.
        await loadFace(resolvedFontFamily())

        // B8/B20: If the tab was closed during the await above, the synchronous
        // onCleanup has already run — bail out so we don't open a WebSocket / Xterm
        // whose teardown would never fire.
        if (disposed) return

        term = new Xterm({
            // The visible caret is our own .xterm-custom-cursor overlay (THE cursor: the same
            // accent bar as every editor) — see buildTerminalTheme's cursor comment.
            // These native options are set for correctness/parity but the native cursor
            // itself is fully transparent, so they have no visible effect.
            cursorBlink: true,
            cursorStyle: 'bar',
            letterSpacing: 0,
            allowTransparency: terminalClear(),
            fontFamily: resolvedFontFamily(),
            fontSize: parseFloat(getComputedStyle(container).fontSize) || 13,
            lineHeight: 1,
            theme: buildTerminalTheme(),
            // A clicked link opens in the default browser, never through xterm's confirm() prompt:
            // see terminalLinks.ts.
            linkHandler: terminalLinkHandler(openExternalUrl),
        })

        fit = new FitAddon()
        term.loadAddon(fit)
        term.loadAddon(new WebLinksAddon(terminalWebLinkActivate(openExternalUrl)))
        term.open(container)
        // The element that receives keystrokes; where Tab lands from outside the pane.
        term.textarea?.setAttribute('data-tab-home', '')
        applyTextMetrics()
        // Entering or leaving the alternate screen swaps the renderer and the row height; the resize
        // this sends makes the program redraw on the new grid.
        term.buffer.onBufferChange(() => {
            syncRenderer()
            applyTextMetrics()
        })
        term.focus()

        // Custom cursor overlay that glides smoothly between positions — xterm's native
        // cursor is a class transferred between inline spans, so CSS transitions don't
        // apply. We render our own absolutely-positioned div and animate transform. It is THE
        // cursor — a --cursor-width accent bar on the cell's left edge, full cell height (global.css's
        // `Terminal.css` section), the same bar every editor draws.
        cursorEl = document.createElement('div')
        cursorEl.className = 'xterm-custom-cursor'
        cursorEl.style.background = terminalAccent()
        container.appendChild(cursorEl)

        // Reposition the cursor overlay. Runs on EVERY xterm render, so it must do NO
        // layout reads — cellW/cellH and the rows-element offset come from the cached
        // metrics (recomputed only on fit/resize). Only buffer coordinates (cheap, no
        // reflow) and style writes happen here.
        const updateCursor = () => {
            if (!term || !cursorEl) return
            // Hide the overlay while the user is scrolled up into the scrollback — the real
            // cursor sits on the (now off-screen) prompt line, so a floating bar would
            // be misleading. onRender fires on scroll, so this toggles promptly.
            const buf = term.buffer.active
            if (buf.viewportY !== buf.baseY) {
                cursorEl.style.opacity = '0'
                return
            }
            cursorEl.style.opacity = ''
            // First paint (or after an xterm reflow that left the metrics at 0): measure once.
            if (cellH === 0) recomputeCursorMetrics()
            // cursorX/Y are in cell units relative to the visible viewport; offset by the
            // padded rows element's position within the container. The bar stands on the
            // cell's LEFT edge, full cell height — where the next character lands; its width is
            // --cursor-width from CSS, not set here.
            const x = rowOffX + buf.cursorX * cellW
            const y = rowOffY + buf.cursorY * cellH
            cursorEl.style.transform = `translate(${x}px, ${y}px)`
            cursorEl.style.height = `${cellH}px`
        }

        recomputeCursorMetrics()
        renderSub = term.onRender(() => updateCursor())
        cursorMoveSub = term.onCursorMove(() => updateCursor())
        // Track whether we're pinned to the bottom. The user scrolling up into the
        // scrollback flips `following` off (so we stop yanking them down on new output);
        // scrolling back to the latest line flips it on. Programmatic scrollToBottom
        // keeps viewportY === baseY, so it leaves `following` true.
        scrollSub = term.onScroll(() => {
            const b = term!.buffer.active
            following = b.viewportY >= b.baseY
        })
        updateCursor()

        // Fix 3: Click-to-position cursor on the current prompt line (Warp-style).
        // Track mousedown position so we only treat single-point clicks as cursor jumps,
        // not drag-to-select.
        let mdX = -1,
            mdY = -1
        downHandler = (e: MouseEvent) => {
            mdX = e.clientX
            mdY = e.clientY
        }
        upHandler = (e: MouseEvent) => {
            if (Math.abs(e.clientX - mdX) > 3 || Math.abs(e.clientY - mdY) > 3)
                return // dragged → ignore
            const rows = getRowsEl()
            if (!ws || ws.readyState !== WebSocket.OPEN || !term || !rows)
                return
            // Only do click-to-position on the NORMAL screen buffer (a shell prompt). In a
            // full-screen TUI (vim, htop, less, the Claude TUI) the app owns the alternate
            // buffer and interprets arrow keys itself — synthesizing \x1b[C/\x1b[D there would
            // scrub through history, move a vim cursor, etc. Bail so clicks stay harmless.
            if (term.buffer.active.type !== 'normal') return
            const rect = rows.getBoundingClientRect()
            const cellW = rect.width / term.cols
            const cellH = rect.height / term.rows
            const targetCol = Math.floor((e.clientX - rect.left) / cellW)
            const targetRow = Math.floor((e.clientY - rect.top) / cellH)
            // Only jump on the cursor's own row (the active prompt line).
            if (targetRow !== term.buffer.active.cursorY) return
            const delta = targetCol - term.buffer.active.cursorX
            if (delta === 0) return
            const seq = (delta > 0 ? '\x1b[C' : '\x1b[D').repeat(
                Math.abs(delta),
            )
            ws.send(stdinFrame(enc.encode(seq)))
        }
        container.addEventListener('mousedown', downHandler)
        container.addEventListener('mouseup', upHandler)

        // Wire up the WebSocket to the backend PTY. We pass our stable term id so that on
        // an ABNORMAL close (reload / network drop) the reconnect REATTACHES to the same
        // live shell instead of spawning a fresh one — the backend keeps the PTY alive for
        // a grace window keyed by this id. A CLEAN close (code 1000) means the shell process
        // exited (the user typed `exit`, Claude quit, etc.): we do NOT reconnect — we close
        // the tab, so a terminal you exit actually goes away instead of respawning.
        const termIdParam = encodeURIComponent(props.id)
        // The provider this tab was opened to run, until the first connection has started it.
        const startParam = () => {
            const start = terminalStart(props.id)
            return start ? `&start=${encodeURIComponent(start)}` : ''
        }
        const connectWs = () => {
            ws = new WebSocket(
                socketUrl(
                    `/terminal?cols=${term!.cols}&rows=${term!.rows}&termId=${termIdParam}${startParam()}`,
                ),
            )
            ws.binaryType = 'arraybuffer'

            ws.onopen = () => {
                reconnectAttempt = 0
                clearTerminalStart(props.id)
                lastOpenAt = performance.now()
                sendResize()
                // Drain anything dropped before the socket was ready (see pendingDropPaths).
                if (pendingDropPaths.length) {
                    const queued = pendingDropPaths
                    pendingDropPaths = []
                    insertPathsAtPrompt(queued)
                }
            }

            // Backend → terminal: raw PTY output, COALESCED to one term.write() per animation frame.
            // A burst (build output, `ls -R`, an animating TUI) arrives as rapid-fire small WS frames;
            // writing each individually queues a per-frame parse in xterm's WriteBuffer whose
            // setTimeout-chained drain monopolizes the timer queue — the "terminal laggy, then fine"
            // backlog. Byte-concatenating frames is stream-identical for a PTY byte stream, and one
            // write per frame lets xterm time-slice cleanly. rAF is paused while the WINDOW is hidden
            // (an inactive in-app tab is display:none — document stays visible, rAF still fires), so
            // a timeout fallback + a byte cap keep a background window's queue bounded and flushing.
            // After the flush parses, re-pin to the bottom if we're following — keeps the viewport
            // tracking new output even while the tab is hidden, where xterm's auto-scroll is
            // suspended. A no-op when already at the bottom.
            let pending: Uint8Array[] = []
            let pendingBytes = 0
            let flushScheduled = false
            let flushFallback: ReturnType<typeof setTimeout> | undefined
            const FLUSH_MAX_BYTES = 512 * 1024 // cap the queue: force a flush mid-burst
            const flushWrites = () => {
                flushScheduled = false
                clearTimeout(flushFallback)
                flushFallback = undefined
                if (disposed || !pending.length || !term) return // a flush can land after unmount
                let data: Uint8Array
                if (pending.length === 1) {
                    data = pending[0]
                } else {
                    data = new Uint8Array(pendingBytes)
                    let off = 0
                    for (const c of pending) {
                        data.set(c, off)
                        off += c.length
                    }
                }
                pending = []
                pendingBytes = 0
                term.write(data, () => {
                    if (following) term?.scrollToBottom()
                })
            }
            ws.onmessage = ev => {
                pending.push(new Uint8Array(ev.data as ArrayBuffer))
                pendingBytes += (ev.data as ArrayBuffer).byteLength
                if (pendingBytes >= FLUSH_MAX_BYTES) {
                    flushWrites()
                    return
                }
                if (flushScheduled) return
                flushScheduled = true
                requestAnimationFrame(flushWrites)
                // rAF never fires while the window is hidden — keep a running terminal draining there.
                flushFallback = setTimeout(flushWrites, 50)
            }

            ws.onclose = ev => {
                if (disposed) return
                // Clean exit (code 1000): the shell process ended. Don't respawn.
                if (ev.code === 1000) {
                    // If the shell died almost immediately after connecting, it likely failed to
                    // start (bad shell/rc) — keep the tab so the error stays visible. Otherwise
                    // the user deliberately exited a working shell: close the tab.
                    const livedMs = lastOpenAt
                        ? performance.now() - lastOpenAt
                        : Infinity
                    if (livedMs < 750) {
                        try {
                            term?.write(
                                '\r\n\x1b[2m[process exited]\x1b[0m\r\n',
                            )
                        } catch {}
                    } else {
                        props.onExit?.()
                    }
                    return
                }
                // Abnormal close: connection dropped but the shell may still be alive on the
                // backend. Reconnect with exponential backoff; the reattach restores it.
                try {
                    term?.write('\r\n\x1b[2m[reconnecting…]\x1b[0m\r\n')
                } catch {}
                const delay = backoffDelay(reconnectAttempt)
                reconnectAttempt++
                reconnectTimer = setTimeout(() => {
                    if (disposed) return
                    connectWs()
                }, delay)
            }

            ws.onerror = () => {
                try {
                    term?.write('\r\n\x1b[31m[backend unavailable]\x1b[0m\r\n')
                } catch {}
            }
        }

        connectWs()

        // Terminal → backend: stdin frames prefixed with 0x00. One listener serves every
        // reconnect: it reads `ws` when a key is typed.
        // Fix 3: use module-scoped `enc` instead of allocating per keystroke.
        dataListener = term.onData(s => {
            if (!ws || ws.readyState !== WebSocket.OPEN) return
            ws.send(stdinFrame(enc.encode(s)))
        })

        // Observe container size changes and refit the terminal.
        // rAF-debounced: collapses the burst of callbacks during a divider drag into one
        // fit()+sendResize() per frame. Also guards against zero-size (display:none).
        ro = new ResizeObserver(entries => {
            const rect = entries[0]?.contentRect
            if (!rect || rect.width === 0 || rect.height === 0) return
            cancelAnimationFrame(resizeRafId)
            resizeRafId = requestAnimationFrame(() => {
                try {
                    fit?.fit()
                    sendResize()
                    recomputeCursorMetrics()
                } catch {
                    /* ignore during teardown */
                }
            })
        })
        ro.observe(container)

        // B8/B20: All teardown is handled by the synchronous onCleanup registered at
        // the top of onMount (before the font-load await), closing over the
        // component-scoped refs. That guarantees cleanup runs even if the tab is closed
        // while the font is still loading.
    })

    // Render a single container div. The parent controls visibility via display:none;
    // this component is mounted once and stays mounted for the tab's lifetime.
    return (
        <div
            ref={container!}
            class="term-host"
            classList={{ 'term-drop-active': dropActive() }}
        >
            <div class="term-drop-layer">
                <DropCue active={dropActive()} />
            </div>
        </div>
    )
}
