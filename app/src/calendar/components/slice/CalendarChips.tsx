// The vault's calendars as chips, the picked ones on.
import { createResource, For, type Component } from 'solid-js'
import ChipToggle from '../../../ui/ChipToggle'
import Text from '../../../ui/Text'
import { findCalendars } from '../../../bases/findCalendars'
import styles from './CalendarChips.module.css'

export type CalendarChipsProps = {
    /** The picked calendars, as `[[name]]`. */
    picked: string[]
    onChange: (picked: string[]) => void
    class?: string
}

/** `[[Calendar.base.jsonl]]`, `[[calendar]]` and `[[Calendar]]` name one calendar. */
const key = (ref: string) =>
    ref.replace(/^\[\[|\]\]$/g, '').replace(/(\.base\.jsonl|\.md)$/, '').toLowerCase()

const CalendarChips: Component<CalendarChipsProps> = props => {
    const [calendars] = createResource(findCalendars)
    const has = (ref: string) => props.picked.some(p => key(p) === key(ref))
    const toggle = (ref: string) =>
        props.onChange(has(ref) ? props.picked.filter(p => key(p) !== key(ref)) : [...props.picked, ref])
    return (
        <div class={`${styles.chips} ${props.class ?? ''}`}>
            <For
                each={calendars()}
                fallback={
                    <Text as="span" size="ui" tone="faint">
                        {calendars.loading ? 'looking for calendars' : 'no calendars in this vault yet'}
                    </Text>
                }
            >
                {c => (
                    <ChipToggle selected={has(c.value)} onToggle={() => toggle(c.value)}>
                        {c.label}
                    </ChipToggle>
                )}
            </For>
        </div>
    )
}

export default CalendarChips
