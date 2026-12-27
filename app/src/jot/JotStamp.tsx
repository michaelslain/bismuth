// app/src/jot/JotStamp.tsx
// The stamp pressed on a jot once it is saved: a heavy typed box holding the word and the time.
import type { Component } from 'solid-js'
import { jotStamp } from '../../../core/src/jotText'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import Text from '../ui/Text'
import styles from './JotStamp.module.css'

export type JotStampProps = { at: Date; class?: string }

const JotStamp: Component<JotStampProps> = props => (
    <div class={`${styles.stamp} ${props.class ?? ''}`}>
        <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} weight="heavy" ink="accent" />
        <Text as="span" size="lead" tone="accent">
            saved
        </Text>
        <Text as="span" size="ui" tone="muted">
            {jotStamp(props.at)}
        </Text>
    </div>
)

export default JotStamp
