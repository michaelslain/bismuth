// app/src/ui/DropCue.tsx — DropCue.tsx is the ONLY importer of DropCue.module.css.
// The "this surface will take the drop" affordance: an inset typed `+ - - +` accent box plus a faint wash,
// laid over the nearest positioned ancestor while `active`. One primitive for every drop host (the
// chat pane, the daemon page) so the cue reads the same wherever a draggable lands.
import { Show, type Component } from 'solid-js'
import AsciiCellEdges from './ascii/AsciiCellEdges'
import styles from './DropCue.module.css'

export type DropCueProps = {
    active: boolean
    className?: string
    /** Edges to type; default all four. A one-row host passes ['top', 'bottom']: its side dashes would be specks. */
    edges?: ('top' | 'right' | 'bottom' | 'left')[]
}

const DropCue: Component<DropCueProps> = props => (
    <Show when={props.active}>
        <div
            class={`${styles.cue} ${props.className ?? ''}`}
            aria-hidden="true"
        >
            <AsciiCellEdges edges={props.edges ?? ['top', 'right', 'bottom', 'left']} ink="accent" />
        </div>
    </Show>
)

export default DropCue
