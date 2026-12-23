// app/src/editor/ColumnLine.tsx
// The dashed line between two columns of a note, with the + that opens a column there on top of it,
// where a table has its corner. It fills its parent and stands in the middle of it.
import { Show, type Component } from 'solid-js'
import DashRule from '../ui/DashRule'
import IconButton from '../ui/IconButton'
import styles from './ColumnLine.module.css'

export type ColumnLineProps = {
    /** Open a column at this line. */
    onAdd: () => void
    /** The press that starts pulling the line to set the widths; without it the line stays put. */
    onPull?: (e: PointerEvent) => void
    /** The line a new column would have, not one that parts two columns. */
    faint?: boolean
}

const ColumnLine: Component<ColumnLineProps> = props => (
    <div class={styles.line}>
        <DashRule orientation="vertical" tone={props.faint ? 'muted' : 'edge'} />
        <Show when={props.onPull}>
            {onPull => <div class={styles.pull} data-column-pull="" onPointerDown={e => e.button === 0 && onPull()(e)} />}
        </Show>
        <div class={styles.add} data-column-add="">
            <IconButton
                icon="Plus"
                label="add a column here"
                quiet
                onMouseDown={e => e.preventDefault()}
                onClick={() => props.onAdd()}
            />
        </div>
    </div>
)

export default ColumnLine
