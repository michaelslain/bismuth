import { For, Show, type Component, type JSX } from 'solid-js'
import { todayISO } from '../../../../../core/src/dates'
import AsciiCellEdges from '../../../ui/ascii/AsciiCellEdges'
import type { TaskRowRef } from '../../taskDrag'
import { onTaskDrop, taskDragOver, TASK_DROP_ATTR } from '../../taskPointerDrag'
import DayGutter from './DayGutter'
import styles from './AllDayRow.module.css'

export type AllDayRowProps = {
    dates: Date[]
    /** One day's contents, given its ISO date. */
    cell: (date: string) => JSX.Element
    /** Grow to fill the parent's remaining height, cells stretched with it. */
    fill?: boolean
    /** Render the left time-gutter spacer. Default true — it aligns these rows with TimeGrid's
     *  hour labels. A grid with no TimeGrid under it (the tasks strip) passes false: there is
     *  nothing to align to and the column is empty. */
    gutter?: boolean
    /** Paint each cell's `AsciiCellEdges` backdrop ring — for a row inside a sticky header (TimeGrid's
     *  all-day row), so content scrolling beneath never shows through the glyph overhang. */
    backdrop?: boolean
    /** Makes every cell a drop target for a dragged task chip (the tasks register). */
    onDropTask?: (ref: TaskRowRef, date: string) => void
    class?: string
}

/** A row of one cell per day under a DayHeaderRow: all-day events, or the tasks register's chips.
 *  Typed as ASCII cells: no top (the header's heavy `=` above is that line), a left `|` each, a right
 *  `|` on the last, and a bottom `-` — this is the last row of its band (and, in `fill` mode, of the
 *  whole grid). The gutter spacer types nothing. */
const AllDayRow: Component<AllDayRowProps> = props => (
    <div class={[styles.row, props.fill ? styles.fill : '', props.class ?? ''].filter(Boolean).join(' ')}>
        <Show when={props.gutter !== false}><DayGutter /></Show>
        <For each={props.dates}>
            {(d, i) => {
                const ds = todayISO(d)
                let cell: HTMLElement | undefined
                return (
                    <div
                        class={styles.cell}
                        data-testid="allday-cell"
                        {...{ [TASK_DROP_ATTR]: props.onDropTask ? ds : undefined }}
                        data-task-over={props.onDropTask && taskDragOver(cell) ? '' : undefined}
                        ref={el => {
                            cell = el
                            onTaskDrop(el, (ref, date) => props.onDropTask?.(ref, date))
                        }}
                    >
                        <div class={styles.content}>
                            {props.cell(ds)}
                        </div>
                        <AsciiCellEdges
                            edges={
                                i() === props.dates.length - 1
                                    ? ['left', 'right', 'bottom']
                                    : ['left', 'bottom']
                            }
                            backdrop={props.backdrop}
                        />
                    </div>
                )
            }}
        </For>
    </div>
)

export default AllDayRow
