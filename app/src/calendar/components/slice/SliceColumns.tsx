// A calendar slice as a typed column for each day. A block too narrow for all of them wraps the
// days onto more rows.
import { Index, Show, type Component } from 'solid-js'
import AsciiCellEdges, { type AsciiEdge } from '../../../ui/ascii/AsciiCellEdges'
import { rowsThatFit, type SliceActions, type SliceDay } from '../../slice'
import SliceDayHead from './SliceDayHead'
import SliceEventLine from './SliceEventLine'
import SliceNothing from './SliceNothing'
import SliceTaskLine from './SliceTaskLine'
import { openSliceTask } from './openSliceTask'
import styles from './SliceColumns.module.css'

export type SliceColumnsProps = {
    days: SliceDay[]
    actions: SliceActions
    /** The block's width and the least a day takes, in px. */
    width: number
    least: number
    class?: string
}

const SliceColumns: Component<SliceColumnsProps> = props => {
    const rows = () => rowsThatFit(props.days.map((_, i) => i), props.width, props.least)
    const edges = (i: number): AsciiEdge[] => {
        const perRow = rows()[0].length
        const all: AsciiEdge[] = ['top', 'left']
        if (i % perRow === perRow - 1 || i === props.days.length - 1) all.push('right')
        // The day under it types the line between them.
        if (i + perRow >= props.days.length) all.push('bottom')
        return all
    }
    return (
        <div class={`${styles.grid} ${props.class ?? ''}`} style={{ '--per-row': rows()[0].length }}>
            <Index each={props.days}>
                {(day, i) => (
                    <div class={styles.day}>
                        <AsciiCellEdges edges={edges(i)} />
                        <SliceDayHead
                            short
                            date={day().date}
                            today={i === 0}
                            onOpen={() => props.actions.openDay(day().date)}
                        />
                        <Index each={day().events}>
                            {e => (
                                <SliceEventLine
                                    stacked
                                    item={e()}
                                    onOpen={() => props.actions.openDay(day().date, e().path)}
                                />
                            )}
                        </Index>
                        <Index each={day().tasks}>
                            {t => (
                                <SliceTaskLine
                                    stacked
                                    item={t()}
                                    onToggle={props.actions.toggle}
                                    onSetStatus={props.actions.setStatus}
                                    onOpen={() => openSliceTask(t(), props.actions)}
                                />
                            )}
                        </Index>
                        <Show when={!day().events.length && !day().tasks.length}>
                            <SliceNothing />
                        </Show>
                    </div>
                )}
            </Index>
        </div>
    )
}

export default SliceColumns
