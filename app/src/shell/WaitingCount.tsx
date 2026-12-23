import { Show, type Component } from 'solid-js'
import StatusDot from '../ui/StatusDot'
import Text from '../ui/Text'
import styles from './WaitingCount.module.css'

export type WaitingCountProps = {
    count: number
    /** Named before the number ("inbox: 3"); left out beside an icon that already says it. */
    label?: string
}

/** How many inbox pages wait, drawn one way wherever the app says so: a gold dot, the colour of a
 *  waiting page's own row, then the number. At zero the dot goes and the text is muted. */
const WaitingCount: Component<WaitingCountProps> = props => (
    <Text
        as="span"
        size="micro"
        weight="inherit"
        tone={props.count > 0 ? 'default' : 'inherit'}
        class={styles.count}
    >
        <Show when={props.count > 0}>
            <StatusDot size="xs" color="var(--gold)" />
        </Show>
        <Text as="span" inherit class={styles.words}>
            {props.label ? `${props.label}: ` : ''}
            {props.count}
        </Text>
    </Text>
)

export default WaitingCount
