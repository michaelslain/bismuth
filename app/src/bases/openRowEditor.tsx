// Imperative opener for <CardEditModal> from a view that has no per-card component of its
// own (TableView/ListView/BulletsView/CardsView) — the pattern is app/src/taskStatusMenu.tsx's
// `openTaskStatusMenu`: mount the shared modal into a detached host node, dispose on close.
//
// KanbanCard/KanbanView own the ORIGINAL wiring (rename/meta/delete) for a card inside a board;
// this module re-derives the same three write paths for a bare Row that isn't sitting inside a
// KanbanView — same two-target split (`canWriteStoredRow`: a row stored in the base's own body
// writes by INDEX via `api.rowUpdate`/`rowDelete`; a note row writes via `setProperty`/`move`/
// `del`, same as FileTree). See taskWrite.ts / KanbanView.tsx's renameCard/setMetaProperty/
// deleteCard for the originals this mirrors.
import type { Row, BaseConfig, ViewConfig } from '../../../core/src/bases/types'
import { CardEditModal } from './CardEditModal'
import { canWriteStoredRow, isProblemRow, isStoredPlaceholder } from './taskWrite'
import { storedTitleColumn, metaColumns } from './kanbanMeta'
import {
    commitRename,
    commitMeta,
    commitDelete,
    createRowWriter,
} from './rowWrites'
import { mountModal } from '../ui/mountModal'
import { openNote } from '../ui/openNote'

/** The `order:`/declared-property id list to show as editable meta on a bare row — mirrors
 *  `metaSource`'s declared-properties fallback (kanbanMeta.ts) minus the `groupBy` exclusion,
 *  which has no meaning outside a kanban board's grouped columns. An explicit view `order:`
 *  always wins; otherwise a base that declares its own properties shows those. */
function fallbackOrder(config: BaseConfig, view: ViewConfig): string[] {
    if (view.order && view.order.length) return view.order
    if (config.declaredProperties && config.declaredProperties.length)
        return config.declaredProperties
    return []
}

/**
 * Imperatively mount <CardEditModal> for `row` — for TableView/ListView/BulletsView/CardsView,
 * none of which host a per-row component (unlike KanbanCard). Self-disposing: closes on save/
 * Escape/outside-click via FormModal, then removes its host node.
 *
 * A `row.index` a caller cannot yet write to (KanbanView's negative optimistic-add sentinel —
 * `isStoredPlaceholder`) is refused: there is nothing real to edit yet.
 */
export function openRowEditor(opts: {
    row: Row
    config: BaseConfig
    view: ViewConfig
    onChanged?: () => void
    focusTarget?: string
    /** The columns THIS view actually shows (`ViewResult.columns`) — when given, these are
     *  what the modal lists instead of re-deriving `fallbackOrder`, so the editor never shows
     *  fewer (or different) properties than the row view it was opened from. Falls back to
     *  `fallbackOrder` when omitted, matching the pre-existing behaviour. */
    columns?: string[]
    /** Every OTHER row's raw value for a property id, restricted by the caller to ARRAY-valued
     *  ones (a tags column's dropdown; see TableView's `arraySiblingsFor`) — feeds the same
     *  fallback KanbanCard's `siblingValues` does. Omitted by a caller with no board of rows
     *  to scan (AddRowAction's freshly-created row, ListView/BulletsView/CardsView today),
     *  which keeps their type-aware editors working, just without that dropdown fill-in. */
    siblingValues?: (id: string) => unknown[]
}): void {
    const { row, config, view, onChanged, focusTarget, columns, siblingValues } = opts
    if (isProblemRow(row)) return // the editor would rename, retag and delete the real note
    if (isStoredPlaceholder(row) || typeof row.note.line === 'number') return
    const owned = canWriteStoredRow(row)
    const titleCol = owned ? storedTitleColumn(view.order ?? []) : 'file.name'
    const metaCols = metaColumns(
        columns && columns.length ? columns : fallbackOrder(config, view),
        titleCol,
    )

    // Every write goes through one writer, so `[open note]` and delete see the latest path.
    const writer = createRowWriter({
        row: () => row,
        titleCol,
        rename: (r, title) => commitRename(r, view, title, onChanged),
        setMeta: (r, id, v) => commitMeta(r, id, v, onChanged),
    })
    mountModal(close => (
        <CardEditModal
            row={row}
            titleCol={titleCol}
            metaCols={metaCols}
            config={config}
            focusTarget={focusTarget}
            // A caller with no board to scan (no rows param) falls back to `[]`.
            siblingValues={siblingValues ?? (() => [])}
            hasFileIdentity={true}
            heading="edit row"
            emptyHint="this row has no editable properties."
            // The modal commits its title on Enter (blur) AND again on close; the writer makes
            // the second a no-op, so a title that did not change never moves.
            onRename={t => void writer.rename(t)}
            onSetMeta={(id, v) => void writer.setMeta(id, v)}
            onDelete={() => {
                close()
                void writer.run(async r => {
                    await commitDelete(r, onChanged)
                    return r
                })
            }}
            onClose={close}
            onOpenNote={
                owned
                    ? undefined
                    : () =>
                          void writer.run(r => {
                              openNote(r.file.path)
                              return r
                          })
            }
        />
    ))
}
