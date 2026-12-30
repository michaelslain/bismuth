// app/src/NoteTitle.tsx
// Inline, display-only note title rendered as a `# <title>` heading at the very
// top of a `.md` editor. The title is a pure function of the file path (see
// noteTitle.ts) and is NEVER written into the markdown body. Editing it and
// committing (Enter or blur) renames the file, reusing the same flow the file
// tree uses: `moveOpen` retargets the open tabs and calls `api.move`. On failure / empty / unchanged the field reverts.
//
// The `#` glyph lives in its own DOM node, separate from the editable input, so
// select-all + delete or repeated backspace inside the field can never remove
// it — the title text is the only thing the user can edit.
import { createMemo, createSignal, createEffect } from 'solid-js'
import { api } from './api'
import { pushFailureToast } from './ui/ToastHost'
import { deriveTitle, renamedPath } from './noteTitleOps'
import { flushBeforeMove } from './editorRegistry'
import { moveUndo, newUndoId } from './treeUndo'
import { announceRename, isPlaceholderName } from './renameUndo'
import { moveOpen } from './pendingMoves'
import { isTaken } from './treeStore'
import { isDismissKey, isConfirmKey } from './ui/widgetKeys'
import Text from './ui/Text'
import TextInput from './ui/TextInput'
import styles from './NoteTitle.module.css'

export function NoteTitle(props: {
    path: string
    /** Overrides the path-derived title. An ACCESSOR, not a value: the widget that mounts this
     *  component is constructed once per path (editor/noteTitleWidget.tsx), so a plain string
     *  would freeze whatever was known at construction. A daemon page's title arrives from a
     *  poll that can settle after mount, and an accessor keeps the heading live through that. */
    title?: () => string | undefined
    /** Display-only: no rename-on-commit, and the field is not editable. For a heading the user
     *  does not own — a daemon page's subject line lives in the file's frontmatter, written by
     *  the daemon, so typing over it must not rename the file out from under the daemon. */
    readOnly?: boolean
}) {
    let inputRef: HTMLTextAreaElement | undefined
    // Title is the override when one is supplied and non-empty, else derived from the path;
    // re-derives automatically when either changes (e.g. renamed from the file tree).
    const title = createMemo(() => {
        const override = props.title?.()
        return override?.trim() ? override : deriveTitle(props.path)
    })

    // Long titles must wrap onto multiple lines instead of being clipped, so the
    // field is a <textarea> whose height auto-grows to fit its content. Reset to
    // `auto` first so it can also shrink when the title gets shorter.
    const autosize = () => {
        if (!inputRef) return
        inputRef.style.height = 'auto'
        inputRef.style.height = `${inputRef.scrollHeight}px`
    }

    // Local edit buffer. Kept in sync with the derived title whenever the path
    // (and thus the title) changes, so an external rename is reflected here too.
    const [draft, setDraft] = createSignal(title())
    createEffect(() => {
        draft()
        autosize()
        // A fresh mount — including CodeMirror virtualizing this block widget OUT of view
        // and back IN as you scroll a long note — can run autosize before the textarea has
        // layout, so scrollHeight reads collapsed (~one descender) and the title is clipped to
        // a sliver (B3). Re-measure after the next frame (layout settled) and once the serif
        // font has loaded (it reflows the height). A CSS min-height floors it meanwhile.
        if (typeof requestAnimationFrame !== 'undefined')
            requestAnimationFrame(autosize)
        if (typeof document !== 'undefined')
            (document as Document & { fonts?: FontFaceSet }).fonts?.ready?.then(
                autosize,
            )
    })
    createEffect(() => setDraft(title()))

    // setEditing-style guard: blur fires after Enter (which blurs the input), so
    // without this the rename would run twice. Also reset on every FOCUS (below) — not just
    // when the title changes — so a no-op focus+blur (commit() sets `done = true` even when
    // there is nothing to rename) can't latch the guard true and silently suppress every
    // LATER edit's own commit.
    let done = false
    createEffect(() => {
        title()
        done = false
    })
    // A rename that is still IN FLIGHT (awaiting the flush or the move). The focus reset of `done` above
    // must not re-arm a commit meanwhile: `props.path` is not retargeted until the flush resolves (App
    // retargets synchronously on the `bismuth-moved` dispatched right after it) — and, in a harness without
    // App, until the move lands — so a blur inside that window would run a second commit with the same
    // from/to: a second `bismuth-moved` and /move, whose failure (the source is already gone) dispatches the
    // REVERSE move, leaving the file at the new path, the tab on the old missing one, and "Rename failed".
    let committing = false

    // The `#` glyph shows only while the title field is focused (clicked into) —
    // mirroring how body-heading `#`s reveal only on the cursor line.
    const [focused, setFocused] = createSignal(false)

    const revert = () => {
        setDraft(title())
        if (inputRef) inputRef.value = title()
    }

    const commit = async () => {
        // Read-only titles never rename. Guarded HERE rather than only by omitting the handler,
        // so no future call path can reach the rename for a heading the user does not own.
        if (props.readOnly) return
        if (done || committing) return
        done = true
        const from = props.path
        const to = renamedPath(from, draft()) // null = empty/whitespace/unchanged
        if (!to) {
            revert()
            return
        }
        committing = true
        try {
            await renameTo(from, to)
        } finally {
            committing = false
        }
    }

    const renameTo = async (from: string, to: string) => {
        // Persist any unsaved edits to the OLD path and AWAIT it BEFORE moving, so the move carries
        // the complete buffer and the editor's path-change cleanup has nothing left to stray-write to
        // the old path (which would re-create it as an empty orphan when you rename mid-autosave). B6.
        // Path-scoped, not the last-focused view: in a split-pane layout the last-
        // focused pane may be a DIFFERENT note than the one whose title is being renamed, which would
        // flush the wrong buffer and skip this one entirely.
        // Then reuse the file-tree rename flow: retarget open tabs immediately, then
        // persist. On failure, an edit that cannot be saved included, revert the field and surface
        // the error like the tree.
        try {
            // A taken name is refused before the tabs are told: one open on the item that has it stays on it.
            if (await isTaken(to)) throw new Error(`${to} already exists`)
            await flushBeforeMove(from)
            // made before the move is asked for, which it then follows like any other
            const undo = moveUndo(newUndoId(), from, true)
            let links = { notes: [] as string[], left: [] as string[] }
            await moveOpen(from, to, async () => (links = await api.move(from, to)))
            // naming a new note for the first time is nothing to undo
            if (!isPlaceholderName(from) || links.notes.length || links.left.length) announceRename(undo, links)
        } catch (e) {
            revert()
            pushFailureToast(`Rename failed: ${(e as Error).message}`, e)
        }
    }

    return (
        <div
            class={styles['note-title']}
            classList={{ [styles.focused]: focused() && !props.readOnly }}
        >
            {/* Non-editable heading glyph — separate DOM from the field. Hidden until
          the field is focused (see CSS), then revealed in mono accent. */}
            <Text
                as="span"
                inherit
                class={styles['note-title-hash']}
                aria-hidden="true"
            >
                #
            </Text>
            {/* The title once more, unseen, as wide as its words: it carries the line under the title of a
          note that ai wrote whole (editor/aiLines.ts). */}
            <Text as="span" inherit class={styles['note-title-ai']} aria-hidden="true">
                <Text as="span" inherit>
                    {draft()}
                </Text>
            </Text>
            <TextInput
                ref={el => (inputRef = el)}
                multiline
                plain
                data-name-field
                class={styles['note-title-input']}
                rows={1}
                value={draft()}
                spellcheck={false}
                readOnly={props.readOnly}
                // Never a Tab stop: reached by click; Tab from it goes to the note (the pane home).
                tabindex={-1}
                onInput={setDraft}
                onFocus={() => {
                    done = false
                    setFocused(true)
                }}
                onKeyDown={e => {
                    // Enter commits (renames) rather than inserting a newline — the title
                    // is a single logical string that merely wraps visually.
                    if (isConfirmKey(e)) {
                        e.preventDefault()
                        inputRef?.blur()
                    } // commit via blur
                    else if (isDismissKey(e)) {
                        revert()
                        inputRef?.blur()
                    }
                }}
                onBlur={() => {
                    setFocused(false)
                    commit()
                }}
            />
        </div>
    )
}
