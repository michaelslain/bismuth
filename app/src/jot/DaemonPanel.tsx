// app/src/jot/DaemonPanel.tsx
// What the daemon icon in the menu bar opens, and what the system-wide jot shortcut opens: the
// daemon's crystal beside the panel's name, the field a thought is typed into, and the way to the daemon's pages.
import { type Component } from 'solid-js'
import DaemonCrystal from '../daemon/DaemonCrystal'
import type { DaemonMood } from '../daemon/daemonCrystalModel'
import DashRule from '../ui/DashRule'
import Popover from '../ui/Popover'
import TabScope from '../ui/TabScope'
import Text from '../ui/Text'
import MenuRow from '../ui/popover/MenuRow'
import JotField, { type JotFieldProps } from './JotField'
import styles from './DaemonPanel.module.css'

export type DaemonPanelProps = {
    mood: DaemonMood
    /** True until the first snapshot lands, so the crystal does not act out a guessed mood. */
    loading?: boolean
    /** Inbox pages waiting for an answer. */
    toReview: number
    onNewChat: () => void
    /** The row while pages wait: `Review 2 pages`. */
    onOpenInbox: () => void
    onClose: () => void
    /** The box itself, for a window that takes its size. */
    ref?: (el: HTMLDivElement) => void
    class?: string
} & Pick<JotFieldProps, 'onFile' | 'onFiled'>

const DaemonPanel: Component<DaemonPanelProps> = props => {
    const rowLabel = () =>
        props.toReview > 0
            ? `Review ${props.toReview} ${props.toReview === 1 ? 'page' : 'pages'}`
            : 'New chat'

    return (
        <Popover ref={el => props.ref?.(el)} tone="menu" class={`${styles.panel} ${props.class ?? ''}`}>
            <div class={styles.stack}>
                <div class={styles.head}>
                    <DaemonCrystal size="compact" mood={props.mood} loading={props.loading} />
                    <Text as="span" size="ui" tone="muted" class={styles.name}>
                        Bismuth Jots
                    </Text>
                </div>
                <TabScope>
                    <JotField
                        class={styles.jot}
                        onFile={props.onFile}
                        onFiled={props.onFiled}
                        onCancel={props.onClose}
                    />
                    <div class={styles.rule}>
                        <DashRule />
                    </div>
                    <MenuRow
                        focusable
                        class={styles.row}
                        label={rowLabel()}
                        onClick={() => {
                            if (props.toReview > 0) props.onOpenInbox()
                            else props.onNewChat()
                            props.onClose()
                        }}
                    />
                </TabScope>
            </div>
        </Popover>
    )
}

export default DaemonPanel
