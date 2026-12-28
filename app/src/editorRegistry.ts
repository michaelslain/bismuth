// Tracks the last-focused CodeMirror view so the template picker can insert into
// the note the user came from — even after opening the palette stole DOM focus.
// Deliberately NOT cleared on blur; only on the view's destroy.
// Also tracks the SET of all live views, so a global change with no per-view caller
// (e.g. editing the custom dictionary) can re-lint every open editor.
import type { EditorView } from '@codemirror/view'
import { requestRelint } from './editor/relint'
import { notePathFacet } from './editor/tableState'
import { noteEditorAt } from './editor/columnHost'
import { isUnder } from './fileTreeOps'
import { belowFrontmatter } from './editor/frontmatterUtils'

let focusedView: EditorView | null = null
const liveViews = new Set<EditorView>()
// Per-view "flush my pending autosave NOW (and await it)" hooks. A rename (NoteTitle / file
// tree) must persist unsaved edits to the OLD path BEFORE moving, or the editor's path-change
// cleanup stray-writes the buffer to the old path AFTER the move, re-creating it as an orphan (B6).
const flushers = new Map<EditorView, () => Promise<void>>()

/** Track a newly-created view for relintAllEditors. Does NOT change the focused view
 *  — focus tracking (for insertIntoFocusedEditor) stays focus-event-driven below, so a
 *  background-mounted editor can't hijack "the note the user came from". */
export function trackEditor(view: EditorView): void {
    liveViews.add(view)
}

export function registerEditor(view: EditorView): void {
    focusedView = view // last-focused, for insertIntoFocusedEditor
    liveViews.add(view) // also ensure membership (idempotent)
}

export function unregisterEditor(view: EditorView): void {
    if (focusedView === view) focusedView = null
    liveViews.delete(view)
    flushers.delete(view)
}

/** The last-focused editor and the note path it shows, or null when none is live or it shows no
 *  note (a config buffer has no path). Dictation types at this caret. */
export function focusedNoteEditor(): { view: EditorView; path: string } | null {
    const view = focusedView
    if (!view || !view.dom.isConnected) return null
    const path = view.state.facet(notePathFacet)
    return path ? { view, path } : null
}

/** Register a view's awaitable autosave-flush (called by the Editor). */
export function setEditorFlush(
    view: EditorView,
    fn: () => Promise<void>,
): void {
    flushers.set(view, fn)
}

/** Flush a SPECIFIC note's editor by its buffer path, regardless of which pane was last
 *  focused — the daemon-page action bar must persist THIS page's pending edits before the
 *  daemon acts on the file, and in a split layout the last-focused view may be a different
 *  note entirely (flushing the wrong buffer AND skipping this one). No-op when the path has
 *  no live editor (nothing typed) — the debounced autosave already covers it. */
export async function flushEditorByPath(path: string): Promise<void> {
    for (const [view, fn] of flushers) {
        if (view.state.facet(notePathFacet) === path) {
            await fn()
            return
        }
    }
}

/** Resolves once every one has landed. One that fails is thrown only when none is still running: whoever
 *  asked may move or delete the files next. */
async function settled(saves: Promise<void>[]): Promise<void> {
    await Promise.allSettled(saves)
    await Promise.all(saves)
}

/** Flush EVERY live editor whose note path is `path` itself or lives under it (`path + '/'`) —
 *  a FOLDER move/rename in the file tree carries every open note beneath it, and
 *  flushEditorByPath's single exact-match-then-return only covers one file (B6). Flushes run
 *  concurrently since they are independent buffers; no-op entries (nothing typed) resolve
 *  immediately alongside the rest. */
export async function flushEditorsAtOrUnder(path: string): Promise<void> {
    const pending: Promise<void>[] = []
    for (const [view, fn] of flushers) {
        const p = view.state.facet(notePathFacet)
        if (p !== null && isUnder(p, path)) pending.push(fn())
    }
    await settled(pending)
}

// ── Non-CodeMirror sidecar writers (chunk-1 review) ─────────────────────────────────────────
// PageInk's ink autosave and CompanionFrontmatter's tag autosave are debounced writers with no
// EditorView (a canvas, and a MarkdownField with no notePathFacet of its own), so neither could
// take part in the flush-before-move/delete protocol above — and a sidecar's own path (`x.png.md`,
// `x.png.draw`) would not match `flushEditorsAtOrUnder`'s `isUnder()` against the BINARY's path
// anyway (folder-prefix semantics: 'x.png.md' does not start with 'x.png/'). Registered instead
// under the binary's OWN path, which every mover/deleter already has in hand.
const sidecarFlushers = new Map<string, Set<() => Promise<void>>>()

/** Register a sidecar writer's awaitable flush under `binaryPath` — call on mount / whenever the
 *  writer starts editing a new binary's sidecar. Returns an unregister function; call it once the
 *  writer's own final flush (if any) has resolved, so a flush racing the teardown can still find
 *  and await this entry. */
export function registerSidecarFlush(
    binaryPath: string,
    fn: () => Promise<void>,
): () => void {
    let set = sidecarFlushers.get(binaryPath)
    if (!set) {
        set = new Set()
        sidecarFlushers.set(binaryPath, set)
    }
    set.add(fn)
    return () => {
        set?.delete(fn)
        if (set && set.size === 0) sidecarFlushers.delete(binaryPath)
    }
}

/** Flush every sidecar writer registered at `path` or under it (same folder-move semantics as
 *  `flushEditorsAtOrUnder`) and await them all. FileTree calls this ALONGSIDE
 *  `flushEditorsAtOrUnder` before dispatching `bismuth-moved`/`bismuth-deleted`, so a pending tag
 *  or ink write can't land at the OLD path after the move/delete and resurrect it as an orphan. */
export async function flushSidecarsAtOrUnder(path: string): Promise<void> {
    const pending: Promise<void>[] = []
    for (const [binaryPath, set] of sidecarFlushers) {
        if (isUnder(binaryPath, path)) {
            for (const fn of set) pending.push(fn())
        }
    }
    await settled(pending)
}

/** Before a move or a rename of `path`: every open editor and sidecar writer saves, not only those of what
 *  moves, since the move rewrites links in other notes that may hold unsaved words. A save of what moves
 *  that fails is thrown, which refuses the move. Another note's is not: its save merges later. */
export async function flushBeforeMove(path: string): Promise<void> {
    const moving: Promise<void>[] = []
    const others: Promise<void>[] = []
    for (const [view, fn] of flushers) {
        const p = view.state.facet(notePathFacet)
        ;(p !== null && isUnder(p, path) ? moving : others).push(fn())
    }
    for (const [binaryPath, set] of sidecarFlushers) {
        for (const fn of set) (isUnder(binaryPath, path) ? moving : others).push(fn())
    }
    await Promise.allSettled([...moving, ...others])
    await Promise.all(moving)
}

/** What a flush throws for the files it could not save, when they are not the one it is registered under. */
export class NotSaved extends Error {
    constructor(readonly paths: string[]) {
        super(`could not save ${paths.join(', ')}`)
    }
}

const lastSaves = new Set<() => Promise<void>>()

/** Register a save run only when the window is about to go. Returns an unregister function. */
export function registerLastSave(fn: () => Promise<void>): () => void {
    lastSaves.add(fn)
    return () => void lastSaves.delete(fn)
}

/** Every open editor's and sidecar writer's flush, and the file each saves ('' when not known). */
export function allSaves(): { path: string; run: () => Promise<void> }[] {
    return [
        ...[...flushers].map(([view, run]) => ({ path: view.state.facet(notePathFacet) ?? '', run })),
        ...[...sidecarFlushers].flatMap(([path, set]) => [...set].map(run => ({ path, run }))),
        ...[...lastSaves].map(run => ({ path: '', run })),
    ]
}

/** Force a lint re-run on every open editor. Used after a change that affects
 *  diagnostics globally but isn't a document edit — e.g. adding/removing a custom
 *  dictionary word — since CM only re-lints on doc changes or an explicit request. */
export function relintAllEditors(): void {
    for (const view of liveViews) requestRelint(view)
}

/** The registered EditorView whose DOM contains `node`, with its CM selection slice + note path.
 *  Null when `node` is not inside any live editor. This is positional, not focus-driven,
 *  so a selection made in a non-focused split pane is attributed correctly. */
export function selectionInView(
    node: Node,
): { path: string | null; selection: string } | null {
    for (const view of liveViews) {
        if (!view.dom.contains(node)) continue
        const { from, to } = view.state.selection.main
        return {
            path: view.state.facet(notePathFacet) ?? null,
            selection: from === to ? '' : view.state.sliceDoc(from, to),
        }
    }
    return null
}

/** Insert text at the focused editor's selection; caret lands at cursorOffset.
 *  Returns false if no editor is registered (e.g. the active pane isn't a note). */
export function insertIntoFocusedEditor(
    text: string,
    cursorOffset: number,
    opts: { belowFrontmatter?: boolean } = {},
): boolean {
    const view = focusedView
    if (!view) return false
    let { from, to } = view.state.selection.main
    // A block of text (a template) never goes above or inside the note's properties: there it would
    // push the `---` off line 1, or land in the YAML, and every property would stop applying.
    if (opts.belowFrontmatter) {
        const at = belowFrontmatter(view.state.doc.toString(), from, to)
        from = at.from
        to = at.to
        text = at.prefix + text
        cursorOffset += at.prefix.length
    }
    view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + cursorOffset },
    })
    view.focus()
    return true
}

/** True when frontmatter inserted at the last-focused editor's caret would be the note's frontmatter:
 *  the caret is at the very start and the note has none yet. */
export function focusedEditorTakesFrontmatter(): boolean {
    const state = focusedView?.state
    return (
        state !== undefined &&
        state.selection.main.from === 0 &&
        !/^---[ \t]*$/.test(state.doc.line(1).text)
    )
}

/** The open editor of `notePath`. The same note can be open in two split panes, or shown inside
 *  another note: the one under the point wins over whichever registered first. */
export function editorOfNote(notePath: string, x: number, y: number): EditorView | null {
    let target: EditorView | null = null
    for (const view of liveViews) {
        if (view.state.facet(notePathFacet) !== notePath) continue
        const r = view.dom.getBoundingClientRect()
        const under = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
        if (under || !target) target = view
        if (under) break
    }
    return target
}

/** Insert `text` into the OPEN editor for `notePath` at the document position under the viewport
 *  point (x, y) — used when a note is dropped onto another note's editor to insert a `[[wikilink]]`
 *  exactly where it was dropped (Row 74b). Falls back to the caret if the point isn't over text.
 *  Returns false if `notePath` has no live CodeMirror view (e.g. it's shown in a base pane). */
export function insertTextAtCoords(
    notePath: string,
    x: number,
    y: number,
    text: string,
): boolean {
    const note = editorOfNote(notePath, x, y)
    if (note) {
        // the words under the point may be in a side by side column, which has an editor of its own
        const view = noteEditorAt(note, x, y)
        const at = view.posAtCoords({ x, y }) ?? view.state.selection.main.head
        view.dispatch({
            changes: { from: at, insert: text },
            selection: { anchor: at + text.length },
        })
        view.focus()
        return true
    }
    return false
}
