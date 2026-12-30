// app/src/editor/contextMenu.ts
// ONE context-menu path for the note editor. A right-click ANYWHERE in the editor
// pops the shared <ContextMenu> (via the `bismuth-context-menu` event App listens
// for) with: any spelling/grammar/property fix actions for the mark under the
// cursor, and standard Copy / Cut / Paste — so replacing the native menu loses
// nothing. Right-clicking a task checkbox still defers to the checkbox status menu.
//
// The emoji library is NOT one of those rows: it rides the menu's QUICK-ACTION RAIL
// (`quickActions`, drawn beside the menu to its left) so it can't get buried under the
// options — see editor/emojiQuickAction.ts for the full #67 rationale.
import { forEachDiagnostic, type Action } from '@codemirror/lint'
import { EditorView } from '@codemirror/view'
import { Prec, type EditorSelection, type Extension } from '@codemirror/state'
import type { MenuItem } from '../ui/ContextMenu'
import { isMacPlatform } from '../platform'
import { requestRelint } from './relint'
import { suppressRightClickWordSelect } from './rightClickSelect'
import { markFieldMenu } from './fieldMenu'
import { isMenuKey } from '../ui/menuKeys'
import { emojiQuickAction, type EmojiInsert, type QuickActionSpec } from './emojiQuickAction'
import { aiLineMenuItems } from './aiLines'
import { addCommentCommand, commentsField } from './comments'
import { columnMenuItems } from './columnsMenu'
import { spotInCallout } from './drawnComments'
import { noteMenuItems } from './noteMenu'
import { partMenuItems } from './partsMenu'
import { canDictate } from './dictationSpot'
import { dictating, toggleDictation } from '../voice/dictation'

export type EditorMenuItem = {
    label: string
    onSelect: () => void
    disabled?: boolean
    icon?: string
    /** The keybinding that does the same; the menu shows its current keys. */
    keybinding?: MenuItem['keybinding']
    separatorBefore?: boolean
    /** Rows of a flyout; the row itself then picks nothing. */
    submenu?: EditorMenuItem[]
}
export type EditorMenuEvent = {
    x: number
    y: number
    items: EditorMenuItem[]
    quickActions?: QuickActionSpec[]
}

export type EditorMenuOptions = {
    /** Where a picked emoji goes, for an editor that is not a note: App's default is the last-focused
     *  note editor's caret. */
    insertEmoji?: (view: EditorView, char: string) => boolean
    /** `false` leaves out the rows that put a note or a part on the page, for text that draws
     *  neither. */
    pageRows?: boolean
    /** Only a right-click on a mark opens this menu; off one the field keeps the system's own, for a
     *  field whose paste takes more than text (the chat composer's pictures). */
    marksOnly?: boolean
}

/** A picked emoji goes to the field or column that was right-clicked. */
export function emojiAtSelection(view: EditorView, char: string): boolean {
    if (!view.dom.isConnected) return false
    const { from, to } = view.state.selection.main
    view.dispatch({
        changes: { from, to, insert: char },
        selection: { anchor: from + char.length },
        userEvent: 'input',
    })
    view.focus()
    return true
}

export function editorContextMenu(options: EditorMenuOptions = {}): Extension {
    const { insertEmoji, pageRows = true, marksOnly = false } = options
    const menuKeys = EditorView.domEventHandlers({
        keydown: e => {
            if (!isMenuKey(e)) return false
            e.preventDefault()
            return true
        },
    })
    /** What was selected as the button went down, and the end of keeping it so. Browsers move the caret on a
     *  right press outside the selection, and WebKit selects the word under any. */
    const pressed = new WeakMap<EditorView, { was: EditorSelection; end: () => void }>()
    const press = EditorView.domEventHandlers({
        mousedown(event, view) {
            pressed.get(view)?.end()
            pressed.delete(view)
            if (marksOnly || (event.button !== 2 && !(event.ctrlKey && isMacPlatform()))) return false
            if (event.button === 2) {
                event.preventDefault()
                if (!view.hasFocus) view.focus()
            }
            const end = suppressRightClickWordSelect(view.contentDOM)
            pressed.set(view, { was: view.state.selection, end })
            // the button can come up outside the editor
            view.dom.ownerDocument.addEventListener('mouseup', end, { capture: true, once: true })
            return false
        },
    })
    const menu = EditorView.domEventHandlers({
        contextmenu(event, view) {
            // A task checkbox owns its own right-click (the status menu in livePreview's
            // contextmenu handler). This handler has higher precedence, and posAtCoords on
            // the checkbox replace-widget resolves to the start of the task TEXT — which falls
            // inside the first word's spelling/grammar squiggle when that word is misspelled.
            // Bail so the checkbox handler downstream gets the event.
            if ((event.target as HTMLElement).closest('.cm-task-checkbox'))
                return false

            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })

            // Fix actions for any diagnostic mark under the cursor (spelling / grammar /
            // property validation). Empty when the click landed off a mark.
            const hits: {
                from: number
                to: number
                message: string
                actions: readonly Action[]
            }[] = []
            if (pos != null) {
                forEachDiagnostic(view.state, (d, from, to) => {
                    if (pos >= from && pos <= to)
                        hits.push({
                            from,
                            to,
                            message: d.message,
                            actions: d.actions ?? [],
                        })
                })
            }

            if (marksOnly && !hits.length) return false
            // Kept open, and the field kept as it is, while a row is picked (fieldMenu.ts).
            if (marksOnly) markFieldMenu()

            event.preventDefault()
            event.stopPropagation() // don't also pop the pane's onContextMenu menu

            // Move the caret to where they clicked, but only when there's no active selection —
            // so the emoji / Paste land at the click point, while a right-click on a
            // deliberately-selected range (to Copy/Cut it) keeps that selection intact.
            const held = pressed.get(view)
            held?.end()
            pressed.delete(view)
            if (held && !held.was.eq(view.state.selection) && held.was.main.to <= view.state.doc.length)
                view.dispatch({ selection: held.was })
            const hadSelection = !view.state.selection.main.empty
            const spot = spotInCallout(view, { x: event.clientX, y: event.clientY, target: event.target }) ?? pos
            if (!hadSelection && spot != null)
                view.dispatch({ selection: { anchor: spot } })

            const items: EditorMenuItem[] = []

            // 1) Diagnostic fixes for the mark under the cursor (when there is one).
            const hit = hits.length ? hits[hits.length - 1] : null
            if (hit) {
                for (const a of hit.actions) {
                    items.push({
                        label: a.name,
                        icon: 'Wrench',
                        onSelect: () => {
                            a.apply(view, hit.from, hit.to)
                            // dict/ignore actions change linter state, not the doc, so a doc-change can't
                            // drive the re-lint; requestRelint forces the sources to re-run. Harper's
                            // WorkerLinter serializes worker messages FIFO, so the dictionary/ignore
                            // mutation enqueued in apply() is processed before this re-lint's lint() call;
                            // the small delay is just margin.
                            setTimeout(() => requestRelint(view), 50)
                            view.focus()
                        },
                    })
                }
                // No actionable fix (e.g. "expected a number") → show the message as a
                // non-clickable (disabled) row, not a fake action.
                if (!hit.actions.length)
                    items.push({
                        label: hit.message,
                        onSelect: () => {},
                        disabled: true,
                    })
            }

            // 2) Standard clipboard actions, so replacing the native menu loses nothing.
            items.push({
                label: 'Copy',
                keybinding: 'copy',
                icon: 'Copy',
                separatorBefore: items.length > 0,
                disabled: !hadSelection,
                onSelect: () => {
                    const { from, to } = view.state.selection.main
                    const text = view.state.sliceDoc(from, to)
                    if (text) void navigator.clipboard?.writeText(text)
                    view.focus()
                },
            })
            items.push({
                label: 'Cut',
                keybinding: 'cut',
                icon: 'Scissors',
                disabled: !hadSelection,
                onSelect: () => {
                    const { from, to } = view.state.selection.main
                    const text = view.state.sliceDoc(from, to)
                    if (text) {
                        void navigator.clipboard?.writeText(text)
                        view.dispatch({
                            changes: { from, to, insert: '' },
                            selection: { anchor: from },
                        })
                    }
                    view.focus()
                },
            })
            items.push({
                label: 'Paste',
                keybinding: 'paste',
                icon: 'Clipboard',
                onSelect: () => {
                    view.focus()
                    void navigator.clipboard
                        ?.readText()
                        .then(text => {
                            if (!text) return
                            const { from, to } = view.state.selection.main
                            view.dispatch({
                                changes: { from, to, insert: text },
                                selection: { anchor: from + text.length },
                                userEvent: 'input.paste',
                            })
                        })
                        .catch(() => {
                            /* clipboard blocked — no-op */
                        })
                },
            })

            // 3) Another note on the page, then side by side columns.
            if (pageRows) items.push(...noteMenuItems(view))
            items.push(...columnMenuItems(view))
            if (pageRows) items.push(...partMenuItems(view))

            // 4) Comment on the selection, or at the click when nothing is selected (a note buffer
            //    only: the comments extension is not in config buffers).
            if (view.state.field(commentsField, false))
                items.push({
                    label: 'Add comment',
                    keybinding: 'add-comment',
                    icon: 'MessageSquare',
                    separatorBefore: true,
                    onSelect: () => {
                        view.focus()
                        addCommentCommand(view)
                    },
                })

            // 5) Dictation, which types at the caret: the click, or the end of the selection.
            if (dictating() || canDictate(view))
                items.push({
                    label: dictating() ? 'Stop dictation' : 'Start dictation',
                    icon: 'Mic',
                    keybinding: 'dictate',
                    onSelect: () => void toggleDictation(view),
                })

            // 6) The marks of what ai wrote, to be cleared.
            items.push(...aiLineMenuItems(view))

            const insert: EmojiInsert | undefined =
                insertEmoji && (char => insertEmoji(view, char))
            window.dispatchEvent(
                new CustomEvent<EditorMenuEvent>('bismuth-context-menu', {
                    // With no `insert`, App's default (the last-focused note editor's caret) is this view.
                    detail: {
                        x: event.clientX,
                        y: event.clientY,
                        items,
                        quickActions: [
                            emojiQuickAction({ focus: () => view.focus(), insert }),
                        ],
                    },
                }),
            )
            return true
        },
    })
    return [Prec.highest(menuKeys), press, menu]
}
