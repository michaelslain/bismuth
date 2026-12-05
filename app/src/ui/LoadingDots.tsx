// app/src/ui/LoadingDots.tsx — LoadingDots.module.css is the ONLY importer.
// Three muted dots that light one after another: the quiet "still loading" mark for a block whose
// content has not arrived (a mermaid diagram while mermaid loads). Steps, like the caret's blink,
// rather than a smooth pulse; with reduced motion the dots hold still.
import type { Component } from 'solid-js'
import Text from './Text'
import styles from './LoadingDots.module.css'

export type LoadingDotsProps = {
    /** Read by screen readers in place of the dots. */
    label?: string
    class?: string
}

const LoadingDots: Component<LoadingDotsProps> = props => (
    <Text
        as="span"
        size="ui"
        tone="muted"
        class={`${styles.dots} ${props.class ?? ''}`}
        role="status"
        aria-label={props.label ?? 'loading'}
    >
        <span class={styles.dot} aria-hidden="true" />
        <span class={styles.dot} aria-hidden="true" />
        <span class={styles.dot} aria-hidden="true" />
    </Text>
)

export default LoadingDots
