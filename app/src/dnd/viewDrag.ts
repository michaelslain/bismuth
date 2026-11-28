// app/src/dnd/viewDrag.ts
// One pointer-events drag controller for any "view" — a top-level tab or a pane.
// On pointerdown we arm; once the pointer crosses a small threshold we commit to a
// drag, show a floating ghost, and resolve the drop target under the cursor on
// every move (via elementFromPoint + data-* attributes, so we never depend on
// cached rects that the animating tab strip would invalidate). On pointerup we
// hand (descriptor, target) to the caller. Escape or a drop on nothing cancels.
//
// The pure geometry (which pane zone, which insertion slot) lives in geometry.ts;
// this module is just the stateful glue and is exercised live in the browser.
import { createSignal, type Accessor } from 'solid-js'
import {
    dropZoneForPoint,
    referenceZoneForPoint,
    insertionIndexForX,
    insertionIndexForY,
    type Zone,
} from './geometry'
import { usesReferenceGeometry } from './noteRef'
import { isDismissKey } from '../ui/widgetKeys'

// A tab/pane can OPTIONALLY carry the vault `path` it displays (a note, image or PDF —
// noteRef.ts's isLinkablePath) so it works as a
// drag SOURCE for the chat-reference / editor-wikilink drop targets (Row 74), same as a
// sidebar note. `note`/`folder` are sidebar file-tree rows (Row 73/74).
export type DragDescriptor =
    | {
          kind: 'tab'
          tabId: string
          label: string
          width: number
          path?: string
      }
    | {
          kind: 'pane'
          tabId: string
          leafId: string
          label: string
          width: number
          path?: string
      }
    | { kind: 'note'; path: string; label: string; width: number }
    | { kind: 'folder'; path: string; label: string; width: number }

export type DropTarget =
    | { kind: 'tabstrip'; index: number }
    // `editor` is true when the pane hosts a live CodeMirror view (Editor.tsx's `data-note-editor`
    // root) — the one source of truth `usesReferenceGeometry`/`isEditorReferenceDrop` both key off,
    // so a base pane (no live editor) never claims the reference geometry or cue.
    | { kind: 'pane'; leafId: string; zone: Zone; editor: boolean }
    // Sidebar file-tree drop targets (Row 73): a folder row, or the tree root (move to vault root).
    | { kind: 'folder'; path: string }
    | { kind: 'root' }
    // A floating chat surface (the Cmd+K popover) marked `data-chat-drop="<chatId>"`: the drop
    // mentions the dragged file in that chat.
    | { kind: 'chat'; chatId: string }

// The pointer position at drop, handed to the drop handler so an editor can resolve the
// exact caret to insert a wikilink at (posAtCoords), not just which pane (Row 74b).
export type DropPoint = { x: number; y: number }

export type DragState = {
    active: boolean // past the threshold → ghost visible, neighbors react
    descriptor: DragDescriptor | null
    x: number // pointer position (viewport)
    y: number
    grabDX: number // cursor offset within the grabbed element, so the ghost
    grabDY: number // sits where you picked it up rather than snapping to center
    target: DropTarget | null
}

const IDLE: DragState = {
    active: false,
    descriptor: null,
    x: 0,
    y: 0,
    grabDX: 0,
    grabDY: 0,
    target: null,
}

const THRESHOLD = 5 // px of travel before a press becomes a drag (vs a click)

/** The vertical translate an element is painted at right now, mid-transition included. */
function slideY(el: Element): number {
    const t = getComputedStyle(el).transform
    return t && t !== 'none' ? new DOMMatrix(t).m42 : 0
}

export type ViewDrag = {
    state: Accessor<DragState>
    // `onTap` fires on pointerup when the press never crossed the drag threshold —
    // i.e. it was a click. Activating a tab on tap (not on press) keeps the
    // previously-active tab's panes as the drop target, so dragging a background
    // tab into the current view works instead of no-op'ing on its own panes.
    startTab: (
        e: PointerEvent,
        tabId: string,
        label: string,
        onTap?: () => void,
        path?: string,
    ) => void
    startPane: (
        e: PointerEvent,
        tabId: string,
        leafId: string,
        label: string,
        path?: string,
    ) => void
    // Sidebar file-tree rows drag through the SAME controller (Row 73/74). The native tap
    // (open/toggle/select) is left to the row's own onClick — a real drag swallows the trailing
    // click so it doesn't also fire (see swallowNextClick).
    startNote: (e: PointerEvent, path: string, label: string) => void
    startFolder: (e: PointerEvent, path: string, label: string) => void
}

export function createViewDrag(
    onDrop: (
        descriptor: DragDescriptor,
        target: DropTarget,
        point: DropPoint,
    ) => void,
): ViewDrag {
    const [state, setState] = createSignal<DragState>(IDLE)

    let origin = { x: 0, y: 0 }
    let grab = { dx: 0, dy: 0 }
    let pending: DragDescriptor | null = null
    let tap: (() => void) | null = null

    // Find the drop target under (x, y). The ghost is pointer-events:none, so
    // elementFromPoint sees through it to the strip / pane below.
    function resolveTarget(x: number, y: number): DropTarget | null {
        const el = document.elementFromPoint(x, y) as Element | null
        if (!el) return null

        // A floating chat surface sits over everything else under the pointer.
        const chat = el.closest('[data-chat-drop]')
        if (chat) {
            const chatId = chat.getAttribute('data-chat-drop')
            if (chatId) return { kind: 'chat', chatId }
        }

        // Sidebar file-tree targets first (a folder row wins over the enclosing root zone).
        const folder = el.closest('[data-drop-folder]')
        if (folder) {
            const path = folder.getAttribute('data-drop-folder')
            if (path) return { kind: 'folder', path }
        }
        if (el.closest('[data-drop-root]')) return { kind: 'root' }

        const strip = el.closest('[data-tabstrip]')
        if (strip) {
            const vertical = strip.getAttribute('data-tabstrip') === 'vertical'
            // The rail's rows slide (a translateY) to preview the drop, so a row's slot is its rect
            // minus its live transform: measuring the slid rect would move the index under a still
            // pointer, and the rows would chase it.
            const chips = [...strip.querySelectorAll('[data-tab-chip]')].map(
                c => {
                    const r = c.getBoundingClientRect()
                    return vertical
                        ? { y: r.top - slideY(c), h: r.height }
                        : { x: r.left, w: r.width }
                },
            )
            const index = vertical
                ? insertionIndexForY(chips as { y: number; h: number }[], y)
                : insertionIndexForX(chips as { x: number; w: number }[], x)
            return { kind: 'tabstrip', index }
        }

        const pane = el.closest('[data-pane-leaf]')
        if (pane) {
            const leafId = pane.getAttribute('data-pane-leaf')
            if (leafId) {
                const r = pane.getBoundingClientRect()
                const rect = { x: r.left, y: r.top, w: r.width, h: r.height }
                const editor = pane.querySelector('[data-note-editor]') !== null
                // The pane's content, off the runtime data-pane-content hook PaneLeaf sets, so we
                // can decide the reference geometry without reaching into App's model.
                const content = pane.getAttribute('data-pane-content') ?? undefined
                // Any drag with a referenceable payload — a sidebar row, a tab or a pane header
                // (drop-to-[[wikilink]], Row 74c) — over a pane hosting a live editor WHOSE CONTENT IS
                // A MARKDOWN NOTE, or over a chat pane, uses the much larger reference zone instead of
                // the split-replace box: almost anywhere on the pane inserts a link or mention, and
                // only the outer edges split.
                // usesReferenceGeometry is the SAME predicate
                // (editorReferencePath, in noteRef.ts) that isEditorReferenceDrop uses to decide the
                // actual drop behaviour, so the band and the drop can never disagree. Self-drop
                // exclusion lives in that shared predicate too, not here: this only decides which
                // zone geometry applies.
                const zone = usesReferenceGeometry(pending, editor, content)
                    ? referenceZoneForPoint(rect, x, y)
                    : dropZoneForPoint(rect, x, y)
                return { kind: 'pane', leafId, zone, editor }
            }
        }
        return null
    }

    function setDraggingClass(on: boolean): void {
        document.documentElement.classList.toggle('view-dragging', on)
    }

    function onMove(e: PointerEvent): void {
        const dx = e.clientX - origin.x
        const dy = e.clientY - origin.y
        const wasActive = state().active
        if (!wasActive && Math.hypot(dx, dy) < THRESHOLD) return // still just a press
        if (!wasActive) setDraggingClass(true)
        e.preventDefault() // suppress text selection mid-drag
        const target = resolveTarget(e.clientX, e.clientY)
        setState({
            active: true,
            descriptor: pending,
            x: e.clientX,
            y: e.clientY,
            grabDX: grab.dx,
            grabDY: grab.dy,
            target,
        })
    }

    function cleanup(): void {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKey)
        setDraggingClass(false)
        pending = null
        tap = null
        setState(IDLE)
    }

    // After a real drag, the browser still fires a trailing `click` on the common ancestor of the
    // press + release elements. The sidebar rows keep their own onClick (open/toggle/select) for taps,
    // so without this a drag would ALSO toggle/open the row it ended on. Swallow exactly one click.
    function swallowNextClick(): void {
        const swallow = (e: MouseEvent) => {
            e.stopPropagation()
            e.preventDefault()
            window.removeEventListener('click', swallow, true)
        }
        window.addEventListener('click', swallow, true)
        // If no click follows (drag ended off any clickable element), drop the listener next tick.
        setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    }

    function onUp(): void {
        const s = state()
        if (s.active) {
            if (s.descriptor && s.target)
                onDrop(s.descriptor, s.target, { x: s.x, y: s.y })
            swallowNextClick()
        } else {
            tap?.() // never crossed the threshold → treat as a click
        }
        cleanup()
    }

    // The OS can steal the pointer mid-drag (touch/pen gesture takeover, swipe-back,
    // a system menu) and fire pointercancel INSTEAD of pointerup. Abort cleanly so we
    // never leak the window listeners or leave the ghost stuck on screen.
    function onCancel(): void {
        cleanup()
    }

    function onKey(e: KeyboardEvent): void {
        if (isDismissKey(e)) cleanup()
    }

    function arm(
        e: PointerEvent,
        descriptor: DragDescriptor,
        rect: DOMRect,
        onTap?: () => void,
    ): void {
        if (e.button !== 0) return // primary button only
        if (pending) return // already armed — a second pointerdown (multi-touch) must not clobber in-flight state
        origin = { x: e.clientX, y: e.clientY }
        grab = { dx: e.clientX - rect.left, dy: e.clientY - rect.top }
        pending = descriptor
        tap = onTap ?? null
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onCancel)
        window.addEventListener('keydown', onKey)
    }

    return {
        state,
        startTab(e, tabId, label, onTap, path) {
            const rect = (
                e.currentTarget as HTMLElement
            ).getBoundingClientRect()
            arm(
                e,
                { kind: 'tab', tabId, label, width: rect.width, path },
                rect,
                onTap,
            )
        },
        startPane(e, tabId, leafId, label, path) {
            const rect = (
                e.currentTarget as HTMLElement
            ).getBoundingClientRect()
            arm(
                e,
                { kind: 'pane', tabId, leafId, label, width: rect.width, path },
                rect,
            )
        },
        startNote(e, path, label) {
            const rect = (
                e.currentTarget as HTMLElement
            ).getBoundingClientRect()
            arm(e, { kind: 'note', path, label, width: rect.width }, rect)
        },
        startFolder(e, path, label) {
            const rect = (
                e.currentTarget as HTMLElement
            ).getBoundingClientRect()
            arm(e, { kind: 'folder', path, label, width: rect.width }, rect)
        },
    }
}
