// app/src/shell/PanelToggle.tsx
// The button at the end of a panel's own toolbar that hides the panel: the sidebar's, and the tab rail's,
// where it also keeps a rail open that only the pointer is holding. The same toggle as Alt+S / Alt+Shift+S
// and the panel's edge line, whose names it shares (edgeHandleLogic.ts).
//
// It goes with its panel: a hidden sidebar and a rail that is a column of icons show no button. The sidebar
// comes back by the arrow left on the window's edge (EdgeHandle's `reveal`), the rail by pointing at it.
import type { Component } from 'solid-js'
import { CommandButton } from './CommandButton'
import { edgeHandleView, type EdgeSide } from './edgeHandleLogic'
import styles from './PanelToggle.module.css'

export type PanelToggleProps = {
    panel: 'sidebar' | 'tab rail'
    /** The sidebar is shown, or the rail is kept open: the button is lit and a press hides the panel. */
    open: boolean
    /** Which window edge the panel sits against: the glyph's column is on that side. */
    side: EdgeSide
    onToggle: () => void
}

const PanelToggle: Component<PanelToggleProps> = props => (
    <div class={styles.end}>
        <CommandButton
            icon={props.side === 'left' ? 'PanelLeft' : 'PanelRight'}
            label={edgeHandleView(props.panel, props.side, props.open).action}
            keybinding={props.panel === 'sidebar' ? 'toggle-sidebar' : 'toggle-tab-rail'}
            on={props.open}
            onClick={props.onToggle}
        />
    </div>
)

export default PanelToggle
