import { Show, type Component } from 'solid-js'
import { Icon } from '../icons/Icon'
import StatusDot from '../ui/StatusDot'
import Text from '../ui/Text'
import styles from './WaitingCount.module.css'

export type WaitingCountProps = {
    count: number
    /** The icon that says what is counted. Left out beside a button that already shows it. */
    icon?: string
    /** The dot's colour while the count is above zero. Default `--gold`, a waiting inbox page's own. */
    color?: string
}

/** A small count, drawn one way wherever the app shows one: a dot in the colour of the thing
 *  counted, its icon, then the number. At zero the dot goes and the rest is muted. */
const WaitingCount: Component<WaitingCountProps> = props => (
    <Text
        as="span"
        size="micro"
        weight="inherit"
        tone={props.count > 0 ? 'default' : 'inherit'}
        class={styles.count}
    >
        <Show when={props.count > 0}>
            <StatusDot size="xs" color={props.color ?? 'var(--gold)'} />
        </Show>
        <Show when={props.icon}>{icon => <Icon value={icon()} />}</Show>
        <Text as="span" inherit class={styles.words}>
            {props.count}
        </Text>
    </Text>
)

export default WaitingCount
