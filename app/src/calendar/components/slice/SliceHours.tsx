// A calendar slice as the hours of each day, cut to the ones in use. What has no time (all-day
// events and tasks) sits above the hours. A block too narrow for every day wraps them.
import { For, Index, type Component } from 'solid-js'
import AsciiCellEdges, { type AsciiEdge } from '../../../ui/ascii/AsciiCellEdges'
import Text from '../../../ui/Text'
import { hourBlocks, hoursInUse, rowsThatFit, sliceTime, type SliceActions, type SliceDay } from '../../slice'
import { settings } from '../../state'
import SliceDayHead from './SliceDayHead'
import SliceEventLine from './SliceEventLine'
import SliceHourBlock from './SliceHourBlock'
import SliceTaskLine from './SliceTaskLine'
import { openSliceTask } from './openSliceTask'
import styles from './SliceHours.module.css'

export type SliceHoursProps = {
    days: SliceDay[]
    actions: SliceActions
    /** The block's width and the least a day takes, in px. */
    width: number
    least: number
    class?: string
}

const SliceHours: Component<SliceHoursProps> = props => {
    const span = () => hoursInUse(props.days)
    const hours = () => Array.from({ length: span().to - span().from }, (_, i) => span().from + i)
    // The gutter takes about half a day's room.
    const rows = () => rowsThatFit(props.days, props.width && props.width - props.least / 2, props.least)
    const untimed = (day: SliceDay) => day.events.filter(e => !e.event.startTime)
    const perRow = () => rows()[0].length
    const sides = (last: boolean): AsciiEdge[] => (last ? ['top', 'left', 'right'] : ['top', 'left'])
    return (
        <div class={`${styles.rows} ${props.class ?? ''}`} style={{ '--hours': hours().length }}>
            <Index each={rows()}>
                {row => (
                    <div class={styles.grid} style={{ '--per-row': perRow() }}>
                        <div class={styles.gutter}>
                            <For each={hours()}>
                                {h => (
                                    <Text as="div" size="micro" tone="muted" class={styles.hour}>
                                        {sliceTime(`${String(h).padStart(2, '0')}:00`, settings.value.militaryTime)}
                                    </Text>
                                )}
                            </For>
                        </div>
                        <Index each={row()}>
                            {(day, i) => (
                                <>
                                    <div class={styles.above} style={{ '--col': i + 2 }}>
                                        <AsciiCellEdges edges={sides(i === row().length - 1)} />
                                        <SliceDayHead
                                            short
                                            date={day().date}
                                            today={day().date === props.days[0].date}
                                            onOpen={() => props.actions.openDay(day().date)}
                                        />
                                        <Index each={untimed(day())}>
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
                                    </div>
                                    <div class={styles.track} style={{ '--col': i + 2 }}>
                                        <For each={hours()}>
                                            {(_, h) => (
                                                <div class={styles.cell}>
                                                    <AsciiCellEdges
                                                        edges={[
                                                            ...sides(i === row().length - 1),
                                                            ...(h() === hours().length - 1 ? ['bottom' as const] : []),
                                                        ]}
                                                    />
                                                </div>
                                            )}
                                        </For>
                                        <Index each={hourBlocks(day().events, span().from)}>
                                            {b => (
                                                <SliceHourBlock
                                                    block={b()}
                                                    onOpen={() => props.actions.openDay(day().date, b().item.path)}
                                                />
                                            )}
                                        </Index>
                                    </div>
                                </>
                            )}
                        </Index>
                    </div>
                )}
            </Index>
        </div>
    )
}

export default SliceHours
