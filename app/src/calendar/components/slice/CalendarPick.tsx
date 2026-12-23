// What a calendar slice shows before it names a calendar: the vault's calendars, to pick from.
import { createSignal, Show, type Component } from 'solid-js'
import Text from '../../../ui/Text'
import TextButton from '../../../ui/TextButton'
import CalendarChips from './CalendarChips'
import styles from './CalendarPick.module.css'

export type CalendarPickProps = {
    /** The picked calendars, as `[[name]]`. */
    onPick: (refs: string[]) => void
    class?: string
}

const CalendarPick: Component<CalendarPickProps> = props => {
    const [picked, setPicked] = createSignal<string[]>([])
    return (
        <div class={`${styles.pick} ${props.class ?? ''}`}>
            <Text as="span" size="ui" tone="muted">
                which calendars?
            </Text>
            <CalendarChips picked={picked()} onChange={setPicked} />
            <Show when={picked().length}>
                <TextButton primary onClick={() => props.onPick(picked())}>
                    show
                </TextButton>
            </Show>
        </div>
    )
}

export default CalendarPick
