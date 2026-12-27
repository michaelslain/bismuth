// One kanban column: its header, its card list (each card a CardFrame around a KanbanCard, or
// around a TaskRow on a tasks board), the drop-gap placeholders the drag engine opens between
// cards, and the add-card composer. Presentational — KanbanView owns the state (which cards a
// column shows, the drag engine, every write) and hands each as props/callbacks. The column's
// `data-kbcol` / `data-hover` / `data-kbcard` / `data-path` attributes are runtime hooks the drag
// engine and the header's CSS read.
import { createSignal, For, Show, type Component } from 'solid-js'
import type { BaseConfig, Row } from '../../../core/src/bases/types'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import IconButton from '../ui/IconButton'
import TextInput from '../ui/TextInput'
import { isConfirmKey, isDismissKey } from '../ui/widgetKeys'
import CardFrame from './CardFrame'
import { KanbanCard } from './KanbanCard'
import KanbanColumnHeader, {
    type KanbanColumnHeaderProps,
} from './KanbanColumnHeader'
import TaskRow from './TaskRow'
import { suppressCardContextMenu } from './kanbanCardMenu'
import { isStoredPlaceholder } from './taskWrite'
import styles from './KanbanColumn.module.css'

export type KanbanColumnProps = KanbanColumnHeaderProps & {
    /** The pointer is over this column — reveals the header's action bar (mirrors CSS :hover). */
    hovered: boolean
    onHover: (hovered: boolean) => void
    /** A card is being dragged over this column. */
    over: boolean
    /** Another column is being dragged over this one (a reorder target). */
    reorderTarget: boolean
    /** This column is the one being dragged. */
    dragging: boolean
    /** The visible card ids, in order (the list is keyed by these strings so a reorder MOVES
     *  card DOM rather than remounting it). */
    ids: string[]
    rowById: (id: string) => Row | undefined
    /** The slot the drag engine has open in THIS column (0..ids.length), else null. */
    overIndex: number | null
    tasks: boolean
    config: BaseConfig
    titleCol: string
    metaCols: string[]
    hideLabels: boolean
    /** Cards are editable (a real base file to write to). */
    cardsEditable: boolean
    /** The image-drop highlight target (a card id), or null. */
    dropCardId: string | null
    onCardPointerDown: (e: PointerEvent, id: string) => void
    onFileDragOver: (e: DragEvent, id: string) => void
    onFileDragLeave: (e: DragEvent, id: string) => void
    onFileDrop: (e: DragEvent, row: Row) => void
    onRenameCard: (row: Row, title: string) => Promise<string | undefined>
    onSetMeta: (row: Row, id: string, value: unknown) => Promise<boolean | void> | boolean | void
    onDeleteCard: (row: Row) => void
    siblingValues: (id: string) => unknown[]
    /** The card dialog's column picker (the grouping property's name + every column), or
     *  undefined when a card cannot change column from its dialog. */
    columnPicker?: { label: string; columns: string[] }
    /** Move a card to the bottom of column `key` (the dialog's column picker). */
    onMoveCard?: (
        id: string,
        key: string,
        landed?: Promise<string | undefined>,
    ) => void
    /** A keydown on a focused card face; returns whether the board used it. */
    onCardKey?: (id: string, e: KeyboardEvent) => boolean
    onToggle?: (row: Row, e: Event) => void
    onSetStatus?: (row: Row, e: MouseEvent) => void
    /** The add-card composer is offered (editable + a writable groupBy). */
    canAdd: boolean
    composing: boolean
    draft: string
    onDraft: (value: string) => void
    onOpenComposer: () => void
    onCloseComposer: () => void
    /** Add the drafted card; resolves once the write is dispatched. */
    onAddCard: () => Promise<void>
}

const KanbanColumn: Component<KanbanColumnProps> = props => (
    <div
        class={styles.kanbanColumn}
        data-kbcol={props.columnKey}
        classList={{
        }}
        style={{ '--kb-col-color': props.color }}
        data-hover={props.hovered ? '' : undefined}
        onPointerEnter={() => props.onHover(true)}
        onPointerLeave={() => props.onHover(false)}
    >
        <KanbanColumnHeader {...props} />

        <div class={styles.kanbanCards}>
            <For each={props.ids}>
                {(id, i) => {
                    const [editing, setEditing] = createSignal(false)
                    const row = () => props.rowById(id)
                    return (
                        <>
                            <div
                                class={`${styles.kanbanPlaceholder} ${
                                    props.overIndex === i()
                                        ? styles.kanbanPlaceholderActive
                                        : ''
                                }`}
                            >
                                <Show when={props.overIndex === i()}>
                                    <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} ink="accent" />
                                </Show>
                            </div>
                            <Show when={row()}>
                                {r => (
                                    <CardFrame
                                        kind={props.tasks ? 'task' : 'note'}
                                        typed
                                        draggable
                                        dropTarget={props.dropCardId === id}
                                        data-kbcard=""
                                        data-path={id}
                                        data-testid="kanban-card"
                                        onPointerDown={e => {
                                            if (!editing())
                                                props.onCardPointerDown(e, id)
                                        }}
                                        onContextMenu={suppressCardContextMenu}
                                        onDragEnter={e =>
                                            props.onFileDragOver(e, id)
                                        }
                                        onDragOver={e =>
                                            props.onFileDragOver(e, id)
                                        }
                                        onDragLeave={e =>
                                            props.onFileDragLeave(e, id)
                                        }
                                        onDrop={e => props.onFileDrop(e, r())}
                                    >
                                        <Show
                                            when={props.tasks}
                                            fallback={
                                                <KanbanCard
                                                    row={r()}
                                                    titleCol={props.titleCol}
                                                    metaCols={props.metaCols}
                                                    config={props.config}
                                                    editable={
                                                        props.cardsEditable &&
                                                        !isStoredPlaceholder(
                                                            r(),
                                                        )
                                                    }
                                                    hideLabels={
                                                        props.hideLabels
                                                    }
                                                    onEditingChange={setEditing}
                                                    onRename={(t, row) =>
                                                        props.onRenameCard(
                                                            row,
                                                            t,
                                                        )
                                                    }
                                                    onSetMeta={(metaId, v, row) =>
                                                        props.onSetMeta(
                                                            row,
                                                            metaId,
                                                            v,
                                                        )
                                                    }
                                                    onDelete={row =>
                                                        props.onDeleteCard(row)
                                                    }
                                                    siblingValues={
                                                        props.siblingValues
                                                    }
                                                    move={
                                                        props.columnPicker && {
                                                            ...props.columnPicker,
                                                            current:
                                                                props.columnKey,
                                                        }
                                                    }
                                                    onMove={(key, landed) =>
                                                        props.onMoveCard?.(
                                                            id,
                                                            key,
                                                            landed,
                                                        )
                                                    }
                                                    onBoardKey={e =>
                                                        props.onCardKey?.(id, e) ?? false
                                                    }
                                                />
                                            }
                                        >
                                            <TaskRow
                                                row={r()}
                                                variant="card"
                                                flush
                                                hideMark
                                                onToggle={(taskRow, e) =>
                                                    props.onToggle?.(taskRow, e)
                                                }
                                                onSetStatus={(taskRow, e) =>
                                                    props.onSetStatus?.(
                                                        taskRow,
                                                        e,
                                                    )
                                                }
                                            />
                                        </Show>
                                    </CardFrame>
                                )}
                            </Show>
                        </>
                    )
                }}
            </For>
            <div
                class={`${styles.kanbanPlaceholder} ${
                    props.overIndex === props.ids.length
                        ? styles.kanbanPlaceholderActive
                        : ''
                }`}
            >
                <Show when={props.overIndex === props.ids.length}>
                    <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} ink="accent" />
                </Show>
            </div>

            {/* Add-card composer (Trello-style) — only when the column value is writable. */}
            <Show when={props.canAdd}>
                <IconButton
                    icon="Plus"
                    label="Add a card"
                    class={styles.kbAddBtn}
                    variant={props.composing ? 'selected' : 'unselected'}
                    onMouseDown={e => e.preventDefault()}
                    onClick={
                        props.composing
                            ? props.onCloseComposer
                            : props.onOpenComposer
                    }
                />
                <Show when={props.composing}>
                    <TextInput
                        multiline
                        checkSpelling
                        class={styles.kbComposer}
                        value={props.draft}
                        placeholder="card title (⏎ add, esc close)"
                        ref={el => queueMicrotask(() => el.focus())}
                        onInput={props.onDraft}
                        onKeyDown={e => {
                            if (isConfirmKey(e)) {
                                e.preventDefault()
                                // Capture the element NOW — after the await, `e.currentTarget` is
                                // null (it only points at the handler's node during dispatch).
                                // Composer focus must survive every add for rapid entry (#93).
                                const el = e.currentTarget
                                void props.onAddCard().then(() => el.focus())
                            } else if (isDismissKey(e)) {
                                props.onCloseComposer()
                            }
                        }}
                        onBlur={() => {
                            if (props.draft.trim() === '')
                                props.onCloseComposer()
                        }}
                    />
                </Show>
            </Show>
        </div>
    </div>
)

export default KanbanColumn
