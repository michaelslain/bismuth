// app/src/PaneLeaf.tsx
// A single pane: renders its content, reports focus/right-click, and is a drop target for the
// pointer-events view-drag (tabs/panes/tree rows — dnd/viewDrag.ts; there is no separate HTML5
// file-drop path any more).
// Promoted out of PaneTree.tsx (where it was an internal, unexported function) unchanged, with its
// header chrome split into `PaneHeader.tsx` and its two drop affordances split into
// `PaneDropZone.tsx` — see those files for why.
//
// Class names are reached through this component's own colocated `PaneLeaf.module.css`. Focus
// reaches the pane's title through ui/paneChrome.ts's `focused` (the bar that owns the chrome dims
// its title when unfocused), not through any selector crossing into another component's styles.
import { createMemo, Show, type Accessor } from 'solid-js'
import styles from './PaneLeaf.module.css'
import type { PaneNode, Leaf } from './panes'
import { PaneContent } from './PaneContent'
import type { EmptyPaneAction } from './emptyPaneActions'
import { PaneHeader } from './PaneHeader'
import { createPaneChrome, PaneChromeContext } from './ui/paneChrome'
import { PaneDropZone } from './PaneDropZone'
import { paneMenuItemsOf } from './paneMenuExtras'
import type { MenuItem } from './ui/ContextMenu'
import { contentLabel, contentIcon } from './tabIds'
import type { DragState } from './dnd/viewDrag'
import { descriptorNotePath, isChatReferenceDrop, isEditorReferenceDrop } from './dnd/noteRef'
import { editorOfNote } from './editorRegistry'
import { noteDropAt } from './editor/noteDrop'
import NoteDropLine from './editor/NoteDropLine'
import { fileOfContent, useFileTheme } from './fileTheme'
import type { Zone } from './dnd/geometry'
import type { NoteCandidate } from './editor/wikilink'
import type { MemoryCandidate } from '../../core/src/memoryRef'

export type PaneTreeProps = {
    node: PaneNode
    focusId: string
    showHeader: boolean // tab is split → show a name header on each pane
    onFocus: (leafId: string) => void
    onResize: (splitId: string, ratio: number) => void
    /** `extra`: rows the content under the pointer added to this right-click (paneMenuExtras.ts). */
    onMenu: (leafId: string, x: number, y: number, extra?: MenuItem[]) => void
    onClose: (leafId: string) => void
    dragState: Accessor<DragState>
    onStartPaneDrag: (e: PointerEvent, leafId: string, label: string) => void
    onSaved: () => void
    onOpen: (path: string) => void
    /** An empty pane's action was picked: fill `leafId` with it (App.tsx fillEmptyLeaf). */
    onEmptyPick: (leafId: string, action: EmptyPaneAction) => void
    noteNames: () => NoteCandidate[]
    memoryNames: () => MemoryCandidate[]
    tagNames: () => string[]
    terminalLabel?: (content: string) => string
    /** The user-set tab name owning a content id — a chat pane's header title follows it. */
    chatTabName?: (content: string) => string | undefined
}

export function PaneLeaf(props: PaneTreeProps & { node: Leaf }) {
    // A chat-reference drop (Row 74): the pointer-drag payload is a referenceable file/folder, this
    // pane shows a chat and the pointer is in the middle — dropping inserts a `[[mention]]` into the
    // composer, NOT a pane split, so the split highlight gives way to a "drop to reference" cue. The
    // outer band splits the chat pane like any other.
    // isChatReferenceDrop is the SAME predicate App's drop handler uses, so the cue can't disagree with
    // what the drop actually does.
    const chatRefDrop = (): boolean => {
        const d = props.dragState()
        return (
            d.active &&
            d.target?.kind === 'pane' &&
            d.target.leafId === props.node.id &&
            isChatReferenceDrop(props.node.content, d.descriptor, d.target.zone)
        )
    }

    // An editor-reference drop (Row 74c): the pointer-drag payload is a referenceable note/embed
    // and this pane hosts a live note editor, dropped in the (much larger) reference zone —
    // dropping inserts a `[[wikilink]]`/`![[embed]]` at the drop point, NOT a pane split. Same
    // shape as chatRefDrop above, and isEditorReferenceDrop is the SAME predicate App's drop
    // handler uses. `d.target.editor` is the one source of truth for "this pane has a live
    // CodeMirror view" — a base pane never claims the cue.
    const editorRefDrop = (): boolean => {
        const d = props.dragState()
        return (
            d.active &&
            d.target?.kind === 'pane' &&
            d.target.leafId === props.node.id &&
            isEditorReferenceDrop(
                props.node.content,
                d.descriptor,
                d.target.zone,
                d.target.editor,
            )
        )
    }

    // A note held between two parts of the page, or past its right edge, goes in whole: a line shows
    // where, in place of the reference cue. The same `noteDropAt` decides the drop itself (App).
    const wholeNote = createMemo(() => {
        const d = props.dragState()
        if (!editorRefDrop() || !props.node.content || !descriptorNotePath(d.descriptor)) return null
        const page = editorOfNote(props.node.content, d.x, d.y)
        return page && noteDropAt(page, d.x, d.y)
    })

    // Drop-zone to highlight: a view drag (tab/pane) reports its live zone when this pane is the
    // current target. Suppressed entirely for a chat-reference or editor-reference drop — those
    // show the reference cue below, never a split zone.
    const activeZone = (): Zone | null => {
        if (chatRefDrop() || editorRefDrop()) return null
        const d = props.dragState()
        if (
            d.active &&
            d.target?.kind === 'pane' &&
            d.target.leafId === props.node.id
        ) {
            return d.target.zone
        }
        return null
    }

    const label = () =>
        props.terminalLabel?.(props.node.content) ??
        contentLabel(props.node.content)

    // Close + drag, handed to the content (ui/paneChrome.ts). A view with a ViewBar claims them and
    // carries the [×] in its own bar, so a split pane shows ONE row; PaneHeader below is the
    // fallback for views that draw no bar (notes, terminal, sheets, drawings).
    const chrome = createPaneChrome({
        split: () => props.showHeader,
        focused: () => props.node.id === props.focusId,
        close: () => props.onClose(props.node.id),
        startDrag: e => props.onStartPaneDrag(e, props.node.id, label()),
        leafId: () => props.node.id,
    })

    // A file with a theme of its own shows in it here, its toolbar included.
    let root!: HTMLDivElement
    useFileTheme(() => root, () => fileOfContent(props.node.content))

    return (
        <div
            ref={root}
            class={styles['pane-leaf']}
            data-pane-leaf={props.node.id}
            // Runtime hook read by dnd/viewDrag.ts's resolveTarget, so it can decide the reference
            // geometry without reaching into App's model. An attribute, not a class: a module class
            // is hashed at build time, so a string-literal class selector would compile and match
            // nothing.
            data-pane-content={props.node.content}
            onMouseDown={() => props.onFocus(props.node.id)}
            onContextMenu={e => {
                e.preventDefault()
                props.onMenu(props.node.id, e.clientX, e.clientY, paneMenuItemsOf(e))
            }}
        >
            <Show when={props.showHeader && !chrome.owner()}>
                <PaneHeader
                    icon={contentIcon(props.node.content)}
                    label={label()}
                    focused={props.node.id === props.focusId}
                    onPointerDown={chrome.startDrag}
                    onClose={chrome.close}
                />
            </Show>
            <div class={styles['pane-body']}>
                <PaneChromeContext.Provider value={chrome}>
                    <PaneContent
                        path={props.node.content}
                        onSaved={props.onSaved}
                        onOpen={props.onOpen}
                        onEmptyPick={action => props.onEmptyPick(props.node.id, action)}
                        noteNames={props.noteNames}
                        memoryNames={props.memoryNames}
                        tagNames={props.tagNames}
                        tabName={() => props.chatTabName?.(props.node.content)}
                    />
                </PaneChromeContext.Provider>
            </div>
            <Show when={activeZone()}>{z => <PaneDropZone zone={z()} />}</Show>
            {/* Reference drop cue (Row 74 + 74c): a full-pane affordance that reads "drop to
          reference" instead of the split-quadrant highlight — a chat-mention drop (any pane
          showing a chat) or an editor-reference drop (a note/embed over a live note editor) both
          mean "this drop won't split", so one cue covers both. */}
            <Show when={chatRefDrop() || (editorRefDrop() && !wholeNote())}>
                <PaneDropZone reference={true} />
            </Show>
            <Show when={wholeNote()}>{drop => <NoteDropLine {...drop().line} />}</Show>
        </div>
    )
}
