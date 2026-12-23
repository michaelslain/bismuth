// app/src/jot/DaemonPanel.tsx
// What the daemon icon in the menu bar opens, and what the system-wide jot shortcut opens: the
// daemon's face, the field a thought is typed into, and the way to the daemon's pages.
import { type Component } from 'solid-js'
import DaemonFace from '../daemon/DaemonFace'
import type { DaemonMood } from '../daemon/daemonFaceModel'
import DashRule from '../ui/DashRule'
import Popover from '../ui/Popover'
import TabScope from '../ui/TabScope'
import MenuRow from '../ui/popover/MenuRow'
import JotField, { type JotFieldProps } from './JotField'
import styles from './DaemonPanel.module.css'

export type DaemonPanelProps = {
    mood: DaemonMood
    /** True until the first snapshot lands, so the face does not act out a guessed mood. */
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
} & Pick<JotFieldProps, 'noteName' | 'onFile' | 'onFiled'>

const DaemonPanel: Component<DaemonPanelProps> = props => {
    const rowLabel = () =>
        props.toReview > 0
            ? `Review ${props.toReview} ${props.toReview === 1 ? 'page' : 'pages'}`
            : 'New chat'

    return (
        <Popover ref={el => props.ref?.(el)} tone="menu" class={`${styles.panel} ${props.class ?? ''}`}>
            <div class={styles.stack}>
                <div class={styles.head}>
                    <DaemonFace size="compact" mood={props.mood} loading={props.loading} />
                </div>
                <TabScope>
                    <JotField
                        class={styles.jot}
                        noteName={props.noteName}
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
