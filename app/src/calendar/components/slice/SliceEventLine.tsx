// One event in a calendar slice: when, its category's dot, what and where.
import { Show, type Component } from 'solid-js'
import PlainButton from '../../../ui/PlainButton'
import StatusDot from '../../../ui/StatusDot'
import Text from '../../../ui/Text'
import { sliceTime, type SliceEvent } from '../../slice'
import { settings } from '../../state'
import styles from './SliceEventLine.module.css'

export type SliceEventLineProps = {
    item: SliceEvent
    /** The title under the time, for a narrow column. */
    stacked?: boolean
    onOpen: () => void
    class?: string
}

const SliceEventLine: Component<SliceEventLineProps> = props => (
    <PlainButton
        class={`${styles.line} ${props.stacked ? styles.stacked : ''} ${props.class ?? ''}`}
        onClick={() => props.onOpen()}
    >
        <Text as="span" size="ui" tone="muted" class={styles.time}>
            {sliceTime(props.item.event.startTime, settings.value.militaryTime)}
        </Text>
        <StatusDot color={props.item.color} />
        <Text as="span" size="ui" class={styles.title}>
            {props.item.event.title}
            <Show when={!props.stacked && props.item.event.location}>
                <Text as="span" size="ui" tone="muted" class={styles.place}>
                    {props.item.event.location}
                </Text>
            </Show>
        </Text>
    </PlainButton>
)

export default SliceEventLine
