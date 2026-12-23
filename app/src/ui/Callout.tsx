// app/src/ui/Callout.tsx
// The app's own set-apart block: a hint a page shows in its own words (Kanban without a group). The
// same typed box a note's `> [!type]` callout is drawn in, which is an HTML string and takes its box
// from ui/typeCallouts.ts instead.
import type { JSX } from 'solid-js'
import AsciiCellEdges from './ascii/AsciiCellEdges'
import styles from './Callout.module.css'

export type CalloutProps = {
    class?: string
    children?: JSX.Element
}

function Callout(props: CalloutProps) {
    return (
        <div class={[styles.callout, props.class].filter(Boolean).join(' ')}>
            <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
            {props.children}
        </div>
    )
}

export default Callout
