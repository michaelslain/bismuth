import { isLinkColumn } from '../../../core/src/linkFix/columns'
import { openNote } from '../ui/openNote'
import NoteLink from '../ui/NoteLink'
import {
    createSignal,
    createEffect,
    createMemo,
    untrack,
    For,
    Show,
} from 'solid-js'
import type { Row, BaseConfig } from '../../../core/src/bases/types'
import { resolveProperty } from '../../../core/src/bases/query'
import { propertyType } from '../../../core/src/bases/properties'
import { bareKey, isTagColumn } from './columnKinds'
import { createRowWriter } from './rowWrites'
import { columnLabel } from './columnLabel'
import { metaVisible, titleOf, writableKey } from './kanbanMeta'
import { canWriteStoredRow } from './taskWrite'
import { propertyEditKind } from './propertyEdit'
import { rowSchema } from '../propertyRegistry'
import { isActivateKey } from '../ui/widgetKeys'
import { CardEditModal } from './CardEditModal'
import BooleanValue from './BooleanValue'
import Text from '../ui/Text'
import DashRule from '../ui/DashRule'
import styles from './KanbanCard.module.css'
import PropertyDisplay from './PropertyDisplay'
import FoldButton from '../ui/FoldButton'
import { cardFoldKey, isCardFolded, setCardFolded } from './cardFold'
import {
    applyOverrides,
    coerceMeta,
    reconcileOverrides,
    withOverride,
    withoutOverride,
    type Overrides,
} from './kanbanOverrides'

/**
 * The face of a kanban card: a read-only title + the view's remaining `order:` properties
 * (`metaCols`) rendered as read-only chips (only the ones that ALREADY have a value — empties
 * are dropped from the compact card face, EXCEPT booleans, which always show). A tap anywhere on
 * the card opens a focused edit MODAL (CardEditModal): tapping the title focuses the title field,
 * tapping a specific property focuses THAT property's editor, tapping the body focuses the first
 * field. The modal lists EVERY declared property (empty or not) with a type-aware editor — the
 * `markdown`/`description` property using the SAME rich Milkdown surface notes use — so a NEW
 * card's empty `description` is finally editable there (the report this fixes).
 *
 * A tap opens the modal; a drag (pointer move past a few px) is left to the card's pointer-drag
 * (KanbanView.startCardDrag), so dragging a card between columns still works.
 */
export function KanbanCard(props: {
    row: Row
    titleCol: string
    metaCols: string[]
    config: BaseConfig
    editable: boolean
    /** Whether the title field and DELETE button render at all. A stored row (one held in a
     *  base's own body, no note file behind it) is now writable by INDEX rather than by path —
     *  `KanbanView`'s `renameCard`/`deleteCard` address it via `api.rowUpdate`/`api.rowDelete`,
     *  same as a real note's `api.move`/`api.del` — so every row `KanbanView` passes down is
     *  rename/delete-capable and this stays `true`. Kept as an escape hatch (default `true`)
     *  rather than removed outright, for a future row shape that genuinely has neither a file
     *  nor a write-back index. */
    hasFileIdentity?: boolean
    /** #105: the kanban view's `hideLabels` toggle — when true, meta rows show only the
     *  value, no label caption above it. Tag rows already skip the label regardless. */
    hideLabels?: boolean
    onEditingChange: (editing: boolean) => void
    /** Resolves to the row's note path AFTER the rename lands (or the unchanged path when
     *  nothing moved), or `undefined` when it failed. `row` here and in the two below is the
     *  card's row as its earlier writes left it, newer than `props.row` until the refetch. */
    onRename: (newTitle: string, row: Row) => Promise<string | undefined>
    /** False (or resolving to it) when the value did not land: the card drops its echo. */
    onSetMeta: (id: string, value: unknown, row: Row) => Promise<boolean | void> | boolean | void
    /** Delete this card's note (trash + undo toast) — the SOLE delete affordance for a kanban card,
     *  offered as a control inside the edit modal (no separate right-click menu). */
    onDelete: (row: Row) => void
    /** Every OTHER row's raw value for a property id, across the whole board — feeds the
     *  modal editor's "select from known values" fallback. */
    siblingValues: (id: string) => unknown[]
    /** The edit dialog's column picker: the grouping property's label, every column key and this
     *  card's own. Absent where a card cannot change column without a drag being wrong too (a
     *  read-only grouping, a task board). */
    move?: { label: string; columns: string[]; current: string }
    /** Move this card to the bottom of column `key` (the dialog's pick, applied on close).
     *  `landed`, when the dialog also wrote the card, settles once those writes land, with the
     *  card's new note path if it was renamed: the move waits for it, so it neither writes a
     *  stale row over them nor addresses a path that no longer exists. */
    onMove?: (key: string, landed?: Promise<string | undefined>) => void
    /** A key pressed on the focused card face, offered to the board first (move or focus another
     *  card); returns true when the board took it. */
    onBoardKey?: (e: KeyboardEvent) => boolean
}) {
    // Local mirror so a commit paints instantly without waiting for a refetch. Re-seed from the row
    // when the ROW's own values change (a refetch landed), NOT while the modal is open — read
    // untracked so an optimistic commit doesn't get clobbered back to stale `props.row` before the
    // server round-trips.
    const [title, setTitle] = createSignal(titleOf(props.row, props.titleCol))
    const [edit, setEdit] = createSignal<{ target?: string } | null>(null)
    // The latest server row, held apart from `props.row`: a queued write can run after a rename
    // has disposed this card, when the prop can no longer be read.
    let serverRow = untrack(() => props.row)
    const writer = createRowWriter({
        row: () => serverRow,
        titleCol: untrack(() => props.titleCol),
        rename: async (row, next) => {
            const path = await props.onRename(next, row)
            if (path === undefined) setTitle(titleOf(row, props.titleCol))
            return path
        },
        setMeta: async (row, id, value) => {
            const landed = await props.onSetMeta(id, value, row)
            if (landed === false) setOverrides(prev => withoutOverride(prev, id, value))
            return landed
        },
    })
    // Every write the open dialog has started, so a column pick applied on close waits for them.
    let dialogWrites: Promise<unknown>[] = []
    createEffect(() => {
        const t = titleOf(props.row, props.titleCol)
        if (untrack(edit) === null) setTitle(t)
    })

    // Optimistic echo of just-committed meta values so the card face shows the new value instantly
    // rather than waiting for the write's refetch. Same idiom as `title` above, generalized to a map
    // since any of several meta properties may be edited (via the modal).
    const [overrides, setOverrides] = createSignal<Overrides>({})
    createEffect(() => {
        const row = props.row // track: re-run when a fresh row lands (refetch)
        serverRow = row
        untrack(() => {
            const cur = overrides()
            const next = reconcileOverrides(cur, row)
            if (next !== cur) setOverrides(next)
        })
    })
    // The row as it should currently DISPLAY: `props.row` with any not-yet-confirmed meta
    // overrides applied.
    const displayRow = (): Row => applyOverrides(props.row, overrides())

    // Meta columns that actually have a value on THIS row — empties render nothing at all on the
    // compact card face (the MODAL lists every declared property, empty or not), EXCEPT a
    // declared/runtime-boolean property, which always shows (see `metaVisible`).
    const visibleMeta = () =>
        props.metaCols.filter(id =>
            // A problem row's `fix` always shows: with no fix yet it holds `ignore`.
            (isLinkColumn(id, 'fix') && props.row.linkFix !== undefined) ||
            metaVisible(
                id,
                resolveProperty(id, displayRow()),
                rowSchema(displayRow()),
            ),
        )

    // The face only tells boolean and markdown apart, and neither depends on the other rows'
    // values, so it passes none: scanning them for every property of every card is quadratic.
    const faceKind = (id: string) =>
        propertyEditKind(
            id,
            resolveProperty(id, displayRow()),
            rowSchema(displayRow()),
            [],
            propertyType(props.config, id),
        ).kind
    // ── Fold ──────────────────────────────────────────────────────────────────────────────
    // Folded shows the title only; every property hides. Remembered
    // per card (cardFold.ts). A stored row is keyed by its title, since every row of a base shares
    // the base's path.
    const foldKey = createMemo(() =>
        cardFoldKey(
            props.row.file.path,
            canWriteStoredRow(props.row)
                ? titleOf(props.row, props.titleCol)
                : undefined,
        ),
    )
    const [folded, setFolded] = createSignal(isCardFolded(foldKey()))
    function toggleFold(): void {
        const next = !folded()
        setFolded(next)
        setCardFolded(foldKey(), next)
    }

    /** One property's read-only value: the shared `[ ]`/`[x]` glyph for a boolean, otherwise the
     *  shared type-aware PropertyDisplay (#100). A markdown block renders as a note does.
     *  The kind is a memo and the row is read only inside the child's props, so a fresh row with
     *  the same value updates the child in place instead of building its note view again. */
    const display = (id: string) => {
        const kind = createMemo(() => faceKind(id))
        const markdown = () => kind() === 'markdown'
        return (
            <Show
                when={kind() === 'boolean'}
                fallback={
                    <PropertyDisplay
                        {...{ id }}
                        markdown={markdown()}
                        row={displayRow()}
                        config={props.config}
                        dense
                        foldKey={
                            markdown() ? `kanban:${foldKey()}:${id}` : undefined
                        }
                    />
                }
            >
                <BooleanValue value={resolveProperty(id, displayRow()) === true} />
            </Show>
        )
    }
    const label = (id: string) => (
        <Text as="div" inherit class={styles.kbKey} data-kb-key>
            <Text as="span" inherit class={styles.kbName}>
                {columnLabel(id, props.config)}
            </Text>
            <Text as="div" inherit class={styles.kbLeader}>
                <DashRule />
            </Text>
        </Text>
    )
    const showKey = (id: string) =>
        !props.hideLabels && !isTagColumn(id)

    // ── Edit modal ────────────────────────────────────────────────────────────────────────
    // A task-line row's `file` is the containing NOTE, not the task (a `source: tasks` board
    // can reach `KanbanCard` without declaring `mode: tasks`) — opening the shared row editor
    // for one would title itself with the note, rename the whole file, and let `delete` trash
    // it. See TableView/BulletsView/CardsView's same guard.
    const taskLine = () => typeof props.row.note.line === 'number'
    // A problem row (broken and lonely notes) never opens the editor: its fields are not the note's.
    const editable = () => props.editable && props.row.linkFix === undefined
    function openEdit(target?: string): void {
        if (!editable() || taskLine()) return
        // The dialog is this card's child, so a press in it reaches the card's own handlers too.
        if (untrack(edit) !== null) return
        dialogWrites = []
        setEdit({ target })
        props.onEditingChange(true)
    }
    function closeEdit(): void {
        setEdit(null)
        props.onEditingChange(false)
    }
    /** Delete from the modal, then close it (the card is gone — nothing left to edit). */
    function commitDelete(): void {
        closeEdit()
        void writer.run(row => {
            props.onDelete(row)
            return row
        })
    }
    /** Rename from the modal's title field: optimistic mirror + persist (KanbanView.renameCard).
     *  The modal commits on blur and again on close; `title()` already holds the first. */
    function commitRename(next: string): void {
        const t = next.trim()
        if (t && t !== title()) {
            setTitle(t)
            dialogWrites.push(writer.rename(t))
        }
    }
    /** Persist a meta value the modal's type-aware editor produced, with an optimistic echo. `null`
     *  clears the key. When the base declares the property's type, coerce through it first (#100). */
    function commitMeta(id: string, value: unknown): void {
        if (writableKey(id) === null) return
        const current =
            (displayRow().note as Record<string, unknown>)[bareKey(id)] ?? null
        const next = coerceMeta(props.config, id, value)
        if (JSON.stringify(next) === JSON.stringify(current)) return // unchanged — no write
        setOverrides(prev => withOverride(prev, id, next))
        dialogWrites.push(writer.setMeta(id, next))
    }

    /** The dialog's column pick, after the dialog's own writes: with none, at once. */
    function moveFromDialog(key: string): void {
        const writes = dialogWrites
        dialogWrites = []
        if (writes.length === 0) return props.onMove?.(key)
        const before = props.row.file.path
        const landed = Promise.all(writes)
            .then(() => writer.run(row => row))
            .then(row => (row.file.path !== before ? row.file.path : undefined))
        props.onMove?.(key, landed)
    }

    // ── Tap-to-edit (not drag) ──────────────────────────────────────────────────────────────
    // The card is `draggable` (KanbanView's pointer-drag), and a small pointer move is a drag, not a
    // tap. Detect the tap ourselves (pointer-up within a few px of pointer-down) and open the modal,
    // targeting whichever element carries `data-edit-target` under the cursor (title / a property id;
    // the bare card body → first field). Anything past the threshold is left to the card's drag.
    let downX = 0
    let downY = 0
    // A press a child already handled (a link, or a list or task fold inside a note-prose block,
    // all of which take their mousedown with preventDefault) is that child's, not a tap on the card.
    let claimed = false
    const onDown = (e: PointerEvent) => {
        downX = e.clientX
        downY = e.clientY
        claimed = false
    }
    const onMouseDown = (e: MouseEvent) => {
        if (e.defaultPrevented) claimed = true
    }
    const tapped = (e: PointerEvent) =>
        Math.abs(e.clientX - downX) + Math.abs(e.clientY - downY) < 6
    const onUp = (e: PointerEvent) => {
        if (!editable() || claimed || !tapped(e)) return
        const el = (e.target as HTMLElement | null)?.closest?.(
            '[data-edit-target]',
        ) as HTMLElement | null
        openEdit(el?.dataset.editTarget)
    }
    // Keyboard path for the same whole-card open — Enter/Space (`isActivateKey`), the card face's
    // own activation gesture under the WAI-ARIA button pattern (role="button"). Acts like a
    // bare-body tap (no `data-edit-target` to resolve), so it opens the modal on the first field.
    // Separate from `onDown`/`onUp` so the pointer drag-vs-tap threshold logic is untouched.
    const onKeyDown = (e: KeyboardEvent) => {
        if (e.target !== e.currentTarget) return
        if (props.onBoardKey?.(e)) {
            e.preventDefault()
            e.stopPropagation()
            return
        }
        if (!editable()) return
        if (!isActivateKey(e)) return
        e.preventDefault()
        openEdit()
    }
    // Right-click opens the same edit modal a tap does — a whole-card affordance, not tied to
    // whichever element sits under the pointer, so no `data-edit-target` resolution here (opens
    // on the first field, same as a bare-body tap). No drag to guard against: a contextmenu event
    // never follows a pointer-drag gesture, but preventDefault still suppresses the native menu
    // and stopPropagation keeps KanbanView's own row-level context menu from also firing.
    const onContextMenu = (e: MouseEvent) => {
        if (!editable()) return
        e.preventDefault()
        e.stopPropagation()
        openEdit()
    }

    return (
        <div
            class={styles.kbCardFace}
            classList={{ [styles.kbFaceEditable]: editable() }}
            tabIndex={editable() ? -1 : undefined}
            role={editable() ? 'button' : undefined}
            aria-label={editable() ? `Edit ${title()}` : undefined}
            onPointerDown={onDown}
            onMouseDown={onMouseDown}
            onPointerUp={onUp}
            onKeyDown={onKeyDown}
            onContextMenu={onContextMenu}
            data-kbface=""
        >
            <Text
                as="div"
                inherit
                class={styles.kbCardTitle}
                classList={{ [styles.kbEditable]: editable() }}
                data-edit-target={props.titleCol}
                data-fold-anchor={visibleMeta().length > 0 ? '' : undefined}
                title={editable() ? 'Click to edit card' : undefined}
            >
                <Show when={visibleMeta().length > 0}>
                    <FoldButton
                        open={!folded()}
                        onToggle={toggleFold}
                        what="card"
                        ownsPointer
                        class={styles.kbFold}
                    />
                </Show>
                <Text as="span" inherit register="prose">
                    <Show when={props.row.linkFix} fallback={title()}>
                        <NoteLink path={props.row.file.path} tone="title">
                            {title()}
                        </NoteLink>
                    </Show>
                </Text>
            </Text>

            <Show when={!folded()}>
                <For each={visibleMeta()}>
                    {id => (
                        <Text
                            as="div"
                            inherit
                            class={styles.kbBlock}
                            data-edit-target={id}
                            // A meta link must not start a native link-drag: it fires
                            // pointercancel and tears the card's pointer-drag down mid-gesture.
                            onDragStart={(e: DragEvent) => e.preventDefault()}
                        >
                            <Show when={showKey(id)}>{label(id)}</Show>
                            <Text as="div" inherit register="prose" class={styles.kbBlockValue}>
                                {display(id)}
                            </Text>
                        </Text>
                    )}
                </For>
            </Show>

            <Show when={edit()}>
                {e => (
                    <CardEditModal
                        row={displayRow()}
                        titleCol={props.titleCol}
                        metaCols={props.metaCols}
                        config={props.config}
                        focusTarget={e().target}
                        siblingValues={props.siblingValues}
                        hasFileIdentity={props.hasFileIdentity}
                        onRename={commitRename}
                        onSetMeta={commitMeta}
                        onDelete={commitDelete}
                        onClose={closeEdit}
                        column={
                            props.move && props.onMove
                                ? { ...props.move, onMove: moveFromDialog }
                                : undefined
                        }
                        onOpenNote={
                            canWriteStoredRow(props.row)
                                ? undefined
                                : () =>
                                      void writer.run(row => {
                                          openNote(row.file.path)
                                          return row
                                      })
                        }
                    />
                )}
            </Show>
        </div>
    )
}
