// app/src/bases/CardEditModal.tsx
// The focused edit modal for a kanban card (opened by KanbanCard on a tap). It lists the card's
// TITLE plus EVERY declared property (empty or not) — unlike the card face, which only shows
// properties that already have a value — so a NEW card's empty `description`/`worktree`/etc. are
// finally editable (the report this fixes). Each property gets a type-aware control:
//   • markdown  → a TRUE-WYSIWYG Milkdown surface (the SAME rich editor notes use, via
//                 MilkdownField) — NOT a plain textarea;
//   • boolean   → an instant Yes/No ChipToggle;
//   • else      → the shared PropertyValueEditor (text/number/date/select/multiselect).
// PropertyControl owns that dispatch; this file owns the markdown surface (drafts, image drop).
// Commits route back through the SAME `onRename`/`onSetMeta` (KanbanCard's optimistic
// commitTitle/commitMeta) the inline editors used, so nothing about persistence changes — only
// where you edit.
import {
    createSignal,
    createMemo,
    For,
    Show,
    untrack,
    onMount,
    onCleanup,
    type JSX,
} from 'solid-js'
import type { Row, BaseConfig } from '../../../core/src/bases/types'
import { resolveProperty } from '../../../core/src/bases/query'
import { propertyType } from '../../../core/src/bases/properties'
import TextButton from '../ui/TextButton'
import IconTextButton from '../ui/IconTextButton'
import EmptyState from '../ui/EmptyState'
import TextInput from '../ui/TextInput'
import Select from '../ui/Select'
import FormModal from '../ui/FormModal'
import ModalHeader from '../ui/ModalHeader'
import ModalBody from '../ui/ModalBody'
import ModalFooter from '../ui/ModalFooter'
import SettingsGrid from '../ui/SettingsGrid'
import SettingsField from '../ui/SettingsField'
import DropCue from '../ui/DropCue'
import MilkdownField from '../ui/MilkdownField'
import PropertyControl from './PropertyControl'
import { propertyEditKind, type PropertyEditKind } from './propertyEdit'
import { rowSchema } from '../propertyRegistry'
import { columnLabel } from './columnLabel'
import { titleOf, writableKey } from './kanbanMeta'
import { isImagePath } from './kanbanImageDrop'
import { embedUploadsIntoValue } from './imageEmbedWrite'
import {
    isFileDrag,
    uploadsFromFiles,
    uploadsFromNativePaths,
    type ImageUpload,
} from './cardImageDrop'
import { pointInDropRect, type NativeDragDetail } from '../nativeDrop'
import { claimNativeDrop } from '../nativeDropRouting'
import type { DocEditorHandle } from '../milkdown/milkdownEditor'
import { isConfirmKey, isDismissKey } from '../ui/widgetKeys'
import styles from './CardEditModal.module.css'

export function CardEditModal(props: {
    /** The card's row — reactive (displayRow), so committed values reflect optimistically. */
    row: Row
    /** The title column id (kanban binds this to file.name). */
    titleCol: string
    /** EVERY declared/`order:` property id (empty or not) — the modal renders all of them. */
    metaCols: string[]
    config: BaseConfig
    /** Which control to focus on open: the title (titleCol / undefined) or a specific property id. */
    focusTarget?: string
    /** Modal title — defaults to "edit card" (the kanban wording). openRowEditor passes
     *  "edit row" for a bare row that isn't sitting on a kanban board. */
    heading?: string
    /** Copy for the empty state when there are no editable columns to list — defaults to the
     *  kanban board's wording. openRowEditor passes a row-flavored equivalent. */
    emptyHint?: string
    /** Every OTHER row's raw value for a property id, across the board — feeds the select fallback. */
    siblingValues: (id: string) => unknown[]
    /** See KanbanCard's prop of the same name — whether the title field and DELETE button
     *  render. Both a real note row and a stored row are write-addressable (by path or by
     *  index respectively), so this is `true` for every row KanbanCard passes down; kept as
     *  an opt-out for a genuinely non-writable row. */
    hasFileIdentity?: boolean
    onRename: (newTitle: string) => void
    onSetMeta: (id: string, value: unknown) => void
    /** Delete this card's note — the SOLE delete affordance for a kanban card (no separate
     *  right-click context-menu path; see KanbanView/KanbanCard). */
    onDelete: () => void
    onClose: () => void
    /** Opens the underlying note (dispatches `bismuth-open`) — supplied only for a NOTE-backed
     *  row (see mount sites: openRowEditor.tsx / KanbanCard.tsx). Absent for a stored row with
     *  no note file behind it (`canWriteStoredRow`). When given, the footer's trailing group
     *  gains `[open note]` before `[done]`. */
    onOpenNote?: () => void
    /** The board column this card sits in, as a picker: a kanban grouped by a writable property
     *  passes it so a card changes column without a drag. The pick moves the card when the modal
     *  closes (the card remounts in its new column, so moving mid-edit would tear the modal down). */
    column?: {
        /** The grouping property's label, e.g. "status". */
        label: string
        /** The card's current column key; '' is the board's "(empty)" column. */
        current: string
        /** Every column key, in board order. */
        columns: string[]
        onMove: (key: string) => void
    }
}) {
    let titleRef: HTMLInputElement | undefined
    const fieldRefs = new Map<string, HTMLElement>()

    const [titleDraft, setTitleDraft] = createSignal(
        untrack(() => titleOf(props.row, props.titleCol)),
    )
    // Latest markdown per markdown-property id — set on every edit, committed on blur / close. Only
    // ids the user actually touched appear here, so an untouched field is never written.
    const mdDrafts: Record<string, string> = {}

    const value = (id: string): unknown => resolveProperty(id, props.row)
    const declType = (id: string) => propertyType(props.config, id)
    const kindOf = (id: string): PropertyEditKind =>
        propertyEditKind(
            id,
            value(id),
            rowSchema(props.row),
            props.siblingValues(id),
            declType(id),
        )
    const writable = (id: string): boolean => writableKey(id) !== null

    const commitTitle = (): void => {
        if ((props.hasFileIdentity ?? true) === false) return // no title field rendered to commit from
        const next = titleDraft().trim()
        if (next && next !== titleOf(props.row, props.titleCol))
            props.onRename(next)
    }
    const commitMarkdown = (id: string): void => {
        if (id in mdDrafts) props.onSetMeta(id, mdDrafts[id])
    }
    /** Flush any drafts that commit lazily (title + markdown fields) before the modal tears down.
     *  The type-aware PropertyValueEditor controls commit on their own blur, so they need no flush. */
    // The column picked in the dialog, applied on close (see the `column` prop).
    const [columnPick, setColumnPick] = createSignal(
        untrack(() => props.column?.current ?? ''),
    )
    const close = (): void => {
        commitTitle()
        for (const id of Object.keys(mdDrafts)) commitMarkdown(id)
        const col = props.column
        const pick = columnPick()
        props.onClose()
        if (col && pick !== col.current) col.onMove(pick)
    }
    const columnOptions = () =>
        (props.column?.columns ?? []).map(key => ({
            value: key,
            label: key === '' ? '(empty)' : key,
        }))

    // The declared columns to render, minus the title (which has its own dedicated field above).
    const cols = createMemo(() =>
        props.metaCols.filter(id => id !== props.titleCol),
    )

    // Focus the requested control once mounted (a microtask so freshly-rendered rows are in the DOM).
    // Markdown fields self-focus via MilkdownField's `autofocus` (their surface mounts async); every
    // other control (and the title) is focused here.
    queueMicrotask(() => {
        const t = props.focusTarget
        if (!t || t === props.titleCol) {
            titleRef?.focus()
            titleRef?.select()
            return
        }
        const rowEl = fieldRefs.get(t)
        if (!rowEl) return
        rowEl.scrollIntoView({ block: 'nearest' })
        rowEl
            .querySelector<HTMLElement>(
                'input, textarea, [data-select-trigger], button',
            )
            ?.focus()
    })

    // ── Image drop onto the description ─────────────────────────────────────────────────────────
    // Drag an image file onto a markdown property (the `description`) and the picture is appended to
    // the text as an ordinary `![[basename]]` embed over a real vault attachment — then renders as
    // the actual image in this very field (inlineNodes.ts draws image embeds as <img>) AND on the
    // card face (renderMarkdown does the same). It commits through the SAME mdDrafts/commitMarkdown
    // path typing already uses, so a dropped image and a typed edit can never disagree.
    //
    // Two intake paths, because an OS file drop is not an in-app pointer drag and we can't choose how
    // the platform delivers it: the packaged WKWebView routes it through Tauri's native handler
    // (`bismuth-native-drag`, real on-disk paths — the path that works in the real app), while a
    // plain browser fires HTML5 `drop` with `dataTransfer.files`. Both live in cardImageDrop.ts,
    // shared with the board's card-face drop.

    // The live Milkdown handle + drop zone per markdown field id (the surface mounts async).
    const fields = new Map<
        string,
        { handle: DocEditorHandle | null; zone: HTMLElement }
    >()
    const [dropField, setDropField] = createSignal<string | null>(null)

    function registerField(
        id: string,
        handle: DocEditorHandle | null,
        zone: HTMLElement,
    ): void {
        fields.set(id, { handle, zone })
    }

    /** Append each uploaded image's embed to the field's markdown, refresh the live surface so the
     *  picture appears at once, and COMMIT immediately — a drop is a deliberate act, so it shouldn't
     *  wait for a blur to reach disk.
     *
     *  The new value comes from the same `embedUploadsIntoValue` the board's card-face drop uses,
     *  so an image dropped here and one dropped on the card produce byte-identical markdown (an
     *  earlier cut inserted at the drop point via ProseMirror and glued the embed onto the end of
     *  the preceding sentence — `description: text.![[img.png]]`). The CURRENT markdown is read off
     *  the live surface AFTER the upload resolves (a reader closure, not a snapshot), so text typed
     *  while the upload ran is kept and un-blurred typing lands in the same commit; a surface that
     *  hasn't mounted yet (the Milkdown chunk is code-split) falls back to the draft/row value, so a
     *  fast drop is never lost. */
    async function insertImages(
        id: string,
        uploads: ImageUpload[],
    ): Promise<void> {
        if (uploads.length === 0) return
        const read = (): string => {
            const handle = fields.get(id)?.handle
            return handle
                ? handle.getMarkdown()
                : (mdDrafts[id] ?? String(untrack(() => value(id)) ?? ''))
        }
        const { value: next, landed } = await embedUploadsIntoValue({
            uploads,
            notePath: props.row.file.path,
            value: read,
        })
        if (landed === 0) return
        mdDrafts[id] = next
        fields.get(id)?.handle?.setMarkdown(next) // programmatic set → no onChange, hence the explicit draft write above
        commitMarkdown(id)
    }

    function onFieldDragOver(e: DragEvent, id: string): void {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault() // required for the drop to fire
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
        setDropField(id)
    }
    function onFieldDragLeave(e: DragEvent, id: string): void {
        // dragleave also fires moving between the zone's own children — ignore those.
        const zone = e.currentTarget as HTMLElement
        const to = e.relatedTarget as Node | null
        if (to && zone.contains(to)) return
        if (dropField() === id) setDropField(null)
    }
    async function onFieldDrop(e: DragEvent, id: string): Promise<void> {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        setDropField(null)
        await insertImages(id, await uploadsFromFiles(e.dataTransfer!.files))
    }

    /** The markdown field whose drop zone contains (x, y) in page CSS px, or null. */
    function fieldAt(x: number, y: number): string | null {
        return (
            [...fields.entries()].find(([, f]) =>
                pointInDropRect(f.zone.getBoundingClientRect(), x, y),
            )?.[0] ?? null
        )
    }

    // Native (Tauri) OS drop: a WINDOW event EVERY surface sees, so hit-test our OWN field rects and
    // only claim it when the cursor is inside one. The modal sits ABOVE the board, so a drop on an
    // open modal's description resolves here while the board's card-face handler finds no card under
    // the (modal-covered) point; `claimNativeDrop` backstops any overlap.
    onMount(() => {
        const onNativeDrag = (ev: Event): void => {
            const d = (ev as CustomEvent<NativeDragDetail>).detail
            if (!d) return
            if (d.type === 'leave') {
                setDropField(null)
                return
            }
            if (d.type !== 'drop') {
                // enter/over — highlight the field under the cursor. Mirrors KanbanView's card highlight.
                setDropField(fieldAt(d.x, d.y))
                return
            }
            void (async () => {
                setDropField(null)
                if (!d.paths.some(isImagePath)) return
                const id = fieldAt(d.x, d.y)
                if (!id) return // not dropped on a description — let another surface handle it
                if (!claimNativeDrop(d)) return // another surface already owns this drop
                await insertImages(id, await uploadsFromNativePaths(d.paths))
            })()
        }
        window.addEventListener('bismuth-native-drag', onNativeDrag)
        onCleanup(() =>
            window.removeEventListener('bismuth-native-drag', onNativeDrag),
        )
    })

    // Build a field's control ONCE. The control TYPE (kind) is fixed for a modal session, so we read
    // it untracked — otherwise `{renderControl(id)}` would become a memo that re-runs (and remounts
    // the editor, losing the Milkdown surface / caret) every time an optimistic commit changes the
    // row. Reactive VALUE reads stay inside the returned controls (prop getters that update in place).
    function renderControl(id: string): JSX.Element {
        const k = untrack(() => kindOf(id))
        const markdown = (): JSX.Element => {
            const initial = untrack(() => String(value(id) ?? ''))
            // Wrap the rich surface in its own drop zone: dragging an image onto the description drops
            // the picture INTO the text (see the "Image drop onto the description" section).
            let zone!: HTMLDivElement
            return (
                <div
                    ref={zone}
                    class={styles.mdDropZone}
                    onDragEnter={e => onFieldDragOver(e, id)}
                    onDragOver={e => onFieldDragOver(e, id)}
                    onDragLeave={e => onFieldDragLeave(e, id)}
                    onDrop={e => void onFieldDrop(e, id)}
                >
                    <MilkdownField
                        value={initial}
                        placeholder="Add a description…"
                        autofocus={props.focusTarget === id}
                        onReady={h => {
                            registerField(id, h, zone)
                        }}
                        onChange={md => {
                            mdDrafts[id] = md
                        }}
                        onBlur={() => commitMarkdown(id)}
                    />
                    <DropCue active={dropField() === id} />
                </div>
            )
        }
        return (
            <PropertyControl
                kind={k}
                writable={writable(id)}
                emptyText="—"
                // Reactive reads: a prop getter, so a read-only field and a toggle update in place.
                value={value(id)}
                markdown={markdown}
                onCommit={v => props.onSetMeta(id, v)}
            />
        )
    }

    return (
        <FormModal
            onClose={close}
            label={props.heading ?? 'edit card'}
            width={460}
        >
            <ModalHeader title={props.heading ?? 'edit card'} onClose={close} />

            <ModalBody>
                <SettingsGrid class={styles.metaVars}>
                    <Show when={props.hasFileIdentity ?? true}>
                        <SettingsField label="title">
                            <TextInput
                                ref={titleRef}
                                checkSpelling
                                value={titleDraft()}
                                placeholder="Untitled"
                                onInput={setTitleDraft}
                                onBlur={commitTitle}
                                onKeyDown={e => {
                                    if (isConfirmKey(e)) {
                                        e.preventDefault()
                                        e.currentTarget.blur()
                                    } else if (isDismissKey(e)) {
                                        // Consume Escape so the host Modal stays open: the first
                                        // Escape cancels this field, a second closes the card.
                                        e.preventDefault()
                                        setTitleDraft(
                                            titleOf(props.row, props.titleCol),
                                        )
                                        e.currentTarget.blur()
                                    }
                                }}
                            />
                        </SettingsField>
                    </Show>

                    <Show when={props.column}>
                        {col => (
                            <SettingsField label={col().label}>
                                <Select
                                    value={columnPick()}
                                    options={columnOptions()}
                                    placeholder="(empty)"
                                    onChange={setColumnPick}
                                />
                            </SettingsField>
                        )}
                    </Show>

                    <For each={cols()}>
                        {id => (
                            <div ref={el => fieldRefs.set(id, el)}>
                                <SettingsField
                                    label={columnLabel(id, props.config)}
                                >
                                    {renderControl(id)}
                                </SettingsField>
                            </div>
                        )}
                    </For>

                    <Show when={cols().length === 0 && !props.column}>
                        <EmptyState>
                            {props.emptyHint ??
                                'this board declares no editable properties.'}
                        </EmptyState>
                    </Show>
                </SettingsGrid>
            </ModalBody>

            <ModalFooter
                leading={
                    <Show when={props.hasFileIdentity ?? true}>
                        <TextButton danger onClick={props.onDelete}>
                            delete
                        </TextButton>
                    </Show>
                }
            >
                <Show when={props.onOpenNote}>
                    {onOpenNote => (
                        <IconTextButton
                            icon="ExternalLink"
                            onClick={() => {
                                close()
                                onOpenNote()()
                            }}
                        >
                            open note
                        </IconTextButton>
                    )}
                </Show>
                <TextButton primary onClick={close}>
                    done
                </TextButton>
            </ModalFooter>
        </FormModal>
    )
}
