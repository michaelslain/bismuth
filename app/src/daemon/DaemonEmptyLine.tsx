// app/src/daemon/DaemonEmptyLine.tsx
// What a daemon list says when it has no rows: one muted line on a row's own pitch and left edge.
import type { Component, JSX } from 'solid-js'
import Text from '../ui/Text'
import styles from './DaemonEmptyLine.module.css'

export type DaemonEmptyLineProps = {
    children: JSX.Element
    class?: string
    'data-testid'?: string
}

const DaemonEmptyLine: Component<DaemonEmptyLineProps> = props => (
    <Text
        size="ui"
        tone="muted"
        class={`${styles.line} ${props.class ?? ''}`}
        data-testid={props['data-testid']}
    >
        {props.children}
    </Text>
)

export default DaemonEmptyLine
