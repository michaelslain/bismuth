// A day's name over what it holds in a calendar slice. A click opens the calendar on that day.
import type { Component } from 'solid-js'
import PlainButton from '../../../ui/PlainButton'
import Text from '../../../ui/Text'
import { weekday } from '../../slice'
import styles from './SliceDayHead.module.css'

export type SliceDayHeadProps = {
    date: string
    today: boolean
    /** Leaves out the weekday beside `today`, for a narrow column. */
    short?: boolean
    onOpen: () => void
    class?: string
}

const SliceDayHead: Component<SliceDayHeadProps> = props => (
    <PlainButton class={`${styles.head} ${props.class ?? ''}`} onClick={() => props.onOpen()}>
        <Text as="span" size="ui" tone={props.today ? 'accent' : 'default'}>
            {props.today ? 'today' : weekday(props.date)}
        </Text>
        <Text as="span" size="ui" tone="muted">
            {props.today && !props.short ? `${weekday(props.date)} ` : ''}
            {Number(props.date.slice(8))}
        </Text>
    </PlainButton>
)

export default SliceDayHead
