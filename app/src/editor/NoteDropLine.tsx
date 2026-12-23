// The dashed line that shows where a dragged note goes in whole.
import type { Component } from 'solid-js'
import { Portal } from 'solid-js/web'
import DashRule from '../ui/DashRule'
import type { NoteDrop } from './noteDrop'
import styles from './NoteDropLine.module.css'

export type NoteDropLineProps = NoteDrop['line']

// Through a Portal: the line is placed in viewport pixels, and a pane contains `fixed` children.
const NoteDropLine: Component<NoteDropLineProps> = props => (
    <Portal>
        <div
            class={styles.line}
            data-note-drop-line=""
            style={{
                left: `${Math.round(props.x)}px`,
                top: `${Math.round(props.y)}px`,
                [props.upright ? 'height' : 'width']: `${props.length}px`,
            }}
        >
            <DashRule tone="accent" orientation={props.upright ? 'vertical' : 'horizontal'} />
        </div>
    </Portal>
)

export default NoteDropLine
