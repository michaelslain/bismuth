// A calendar slice as a list under each day. A day with nothing on it is left out, except today.
import { Index, Show, type Component } from 'solid-js'
import type { SliceActions, SliceDay } from '../../slice'
import SliceDayHead from './SliceDayHead'
import SliceEventLine from './SliceEventLine'
import SliceNothing from './SliceNothing'
import SliceTaskLine from './SliceTaskLine'
import { openSliceTask } from './openSliceTask'
import styles from './SliceList.module.css'

export type SliceListProps = { days: SliceDay[]; actions: SliceActions; class?: string }

const SliceList: Component<SliceListProps> = props => {
    const shown = () => props.days.filter((d, i) => i === 0 || d.events.length || d.tasks.length)
    const timed = () => props.days.some(d => d.events.length)
    return (
        <div class={`${styles.list} ${props.class ?? ''}`}>
            <Index each={shown()}>
                {day => (
                    <div>
                        <SliceDayHead
                            date={day().date}
                            today={day().date === props.days[0].date}
                            onOpen={() => props.actions.openDay(day().date)}
                        />
                        <Index each={day().events}>
                            {e => (
                                <SliceEventLine
                                    item={e()}
                                    onOpen={() => props.actions.openDay(day().date, e().path)}
                                />
                            )}
                        </Index>
                        <Index each={day().tasks}>
                            {t => (
                                <SliceTaskLine
                                    item={t()}
                                    timed={timed()}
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

export default SliceList
