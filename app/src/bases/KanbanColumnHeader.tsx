// A kanban column's header: the app's shared group header (`ui/GroupHeader`, the one List, Table,
// Cards and Bullets draw) without its count, so a lane reads as the same kind of group as theirs,
// over the typed `=` underline that lines up with the cards' boxes. On an editable board the dot
// is a ColorChip trigger laid over GroupHeader's reserved dot slot; while renaming, the name
// field takes the label's place. The hover-revealed rename/delete IconBar (pencil, `[x]`) sits at the header's
// right edge. Presentational: the caller owns which column is renaming / which picker is open and
// what each action writes. The whole header is the column-drag handle, so the controls inside
// claim their own gestures.
import { Show, type Component } from 'solid-js'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import ColorChip from '../ui/ColorChip'
import GroupHeader from '../ui/GroupHeader'
import IconBar from '../ui/IconBar'
import IconButton from '../ui/IconButton'
import StatusDot from '../ui/StatusDot'
import RemoveRowButton from '../ui/RemoveRowButton'
import Text from '../ui/Text'
import KanbanColumnNameInput from './KanbanColumnNameInput'
import styles from './KanbanColumnHeader.module.css'

export type KanbanColumnHeaderProps = {
    /** The column's group key; '' is the no-value "(empty)" lane (renamable, never deletable). */
    columnKey: string
    /** The column's EFFECTIVE colour (the override, else the auto hash) — ColorChip needs the
     *  colour in use, not the stored null. */
    color: string
    /** Whether `color` came from a stored `groupColors` override (else it is the auto colour). */
    hasOverride: boolean
    /** The raw palette entries the picker offers, handed back verbatim by `onPickColor`. */
    palette: readonly string[]
    /** The colour picker is offered (a real base file to persist into). */
    editable: boolean
    /** The rename/delete bar is offered (editable + a writable groupBy). */
    actions: boolean
    renaming: boolean
    /** Every OTHER column's key — a rename to one of these is refused inline. */
    existing: string[]
    pickerOpen: boolean
    onTogglePicker: () => void
    /** A palette entry, or null for the auto entry. */
    onPickColor: (color: string | null) => void
    onStartRename: () => void
    onRename: (to: string) => void
    onCancelRename: () => void
    onDelete: () => void
    onPointerDown: (e: PointerEvent) => void
}

const KanbanColumnHeader: Component<KanbanColumnHeaderProps> = props => {
    // The picker anchors to the whole header row so it opens below the header rule.
    let headerEl: HTMLDivElement | undefined
    const name = () => (props.columnKey === '' ? '(empty)' : props.columnKey)
    return (
        <div
            ref={headerEl}
            class={styles.header}
            data-testid="kanban-column-header"
            onPointerDown={e => props.onPointerDown(e)}
        >
            <Show
                when={props.renaming}
                fallback={
                    <GroupHeader
                        label={name()}
                        color={props.color}
                        dot={!props.editable}
                        strong
                        class={styles.group}
                    />
                }
            >
                <Text as="span" inherit class={styles.dotSlot}>
                    <StatusDot color={props.color} />
                </Text>
                <KanbanColumnNameInput
                    initial={props.columnKey}
                    existing={props.existing}
                    selectOnMount
                    className={styles.nameField}
                    onSubmit={props.onRename}
                    onCancel={props.onCancelRename}
                />
            </Show>
            {/* GroupHeader keeps its dot's slot when `dot` is false; the picker trigger sits in
                exactly that slot, so an editable lane's dot is where a read-only lane's is. */}
            <Show when={props.editable && !props.renaming}>
                <Text as="span" inherit class={styles.chipSlot}>
                    <ColorChip
                        trigger={<StatusDot color={props.color} />}
                        anchor={() => headerEl}
                        placement="below"
                        color={props.color}
                        palette={props.palette}
                        open={props.pickerOpen}
                        onToggle={props.onTogglePicker}
                        onPick={props.onPickColor}
                        auto={{
                            label: 'auto',
                            selected: !props.hasOverride,
                            onPick: () => props.onPickColor(null),
                        }}
                    />
                </Text>
            </Show>
            <Show when={props.actions && !props.renaming}>
                <IconBar label="Column actions" class={styles.actions}>
                    <IconButton
                        icon="Pencil"
                        label="Rename column"
                        onClick={props.onStartRename}
                    />
                    {/* The "(empty)" lane is where cards with no value live: it is not a
                        column that can be deleted. */}
                    <Show when={props.columnKey !== ''}>
                        <RemoveRowButton
                            label="Delete column"
                            onClick={props.onDelete}
                        />
                    </Show>
                </IconBar>
            </Show>
            <AsciiCellEdges
                edges={['bottom']}
                edgeWeight={{ bottom: 'heavy' }}
                class={styles.underline}
            />
        </div>
    )
}

export default KanbanColumnHeader
