// app/src/jot/DaemonPanel.tsx
// What the daemon icon in the menu bar opens, and what the system-wide jot shortcut opens: the
// daemon's crystal beside the panel's name, and the field a thought is typed into.
import { type Component } from 'solid-js'
import DaemonCrystal from '../daemon/DaemonCrystal'
import type { DaemonMood } from '../daemon/daemonCrystalModel'
import Popover from '../ui/Popover'
import TabScope from '../ui/TabScope'
import Text from '../ui/Text'
import JotField, { type JotFieldProps } from './JotField'
import styles from './DaemonPanel.module.css'

export type DaemonPanelProps = {
    mood: DaemonMood
    /** True while the daemon's state is being read, so the crystal does not act out a guessed or old mood. */
    loading?: boolean
    onClose: () => void
    /** The box itself, for a window that takes its size. */
    ref?: (el: HTMLDivElement) => void
    class?: string
} & Pick<JotFieldProps, 'onFile' | 'onFiled'>

const DaemonPanel: Component<DaemonPanelProps> = props => {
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
                </TabScope>
            </div>
        </Popover>
    )
}

export default DaemonPanel
