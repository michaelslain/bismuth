// app/src/daemon/DaemonMoreLine.tsx
// The trailing line under the crons list that stands for the disabled crons: `show 2 disabled`,
// then `hide disabled`. The label and what a click does are the caller's; this owns the row inset
// and the button semantics.
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import styles from './DaemonMoreLine.module.css'

export type DaemonMoreLineProps = {
    /** What the line says, e.g. `show 2 disabled`. */
    label: string
    /** Called on a click: the crons list shows or hides its disabled rows. */
    onOpen?: () => void
    class?: string
}

function DaemonMoreLine(props: DaemonMoreLineProps) {
    return (
        <PlainButton
            class={`${styles.line} ${props.class ?? ''}`}
            onClick={() => props.onOpen?.()}
            data-testid="daemon-more-line"
        >
            <Text as="span" size="ui" tone="muted">
                {props.label}
            </Text>
        </PlainButton>
    )
}

export default DaemonMoreLine
