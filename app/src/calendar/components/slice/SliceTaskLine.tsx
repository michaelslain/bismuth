// One task in a calendar slice: its box, its category's dot and its words. The box ticks it in
// place; the words open its editor.
import { Show, type Component } from 'solid-js'
import type { Row } from '../../../../../core/src/bases/types'
import TaskCheck from '../../../bases/TaskCheck'
import TaskText from '../../../bases/TaskText'
import { checkStatus } from '../../../bases/taskDisplay'
import PlainButton from '../../../ui/PlainButton'
import StatusDot from '../../../ui/StatusDot'
import Text from '../../../ui/Text'
import type { SliceTask } from '../../slice'
import styles from './SliceTaskLine.module.css'

export type SliceTaskLineProps = {
    item: SliceTask
    /** The words under the box, for a narrow column. */
    stacked?: boolean
    /** Lines the box up under event times. */
    timed?: boolean
    onToggle: (row: Row, e: Event) => void
    onSetStatus: (row: Row, e: MouseEvent) => void
    onOpen: (row: Row) => void
    class?: string
}

const SliceTaskLine: Component<SliceTaskLineProps> = props => {
    const row = () => props.item.task.row
    const words = () => String(row().note.description ?? '')
    return (
        <div
            class={`${styles.line} ${props.stacked ? styles.stacked : props.timed ? styles.timed : ''} ${props.class ?? ''}`}
        >
            <Text as="span" size="ui" class={styles.box}>
                <TaskCheck
                    status={checkStatus(row().note.status)}
                    label={words()}
                    onToggle={e => props.onToggle(row(), e)}
                    onSetStatus={e => props.onSetStatus(row(), e)}
                />
            </Text>
            <StatusDot color={props.item.color} />
            <PlainButton class={styles.title} onClick={() => props.onOpen(row())}>
                <Text as="span" size="ui" tone={row().note.resolved ? 'faint' : 'default'}>
                    <TaskText text={words()} />
                </Text>
                <Show when={props.item.task.late > 0}>
                    <Text as="span" size="ui" tone="danger" class={styles.late}>
                        {`${props.item.task.late}d late`}
                    </Text>
                </Show>
            </PlainButton>
        </div>
    )
}

export default SliceTaskLine
