// app/src/shell/DragGhost.tsx
// The floating ghost that follows the cursor during a tab/pane drag — lifted out of App.tsx
// verbatim. `pointer-events: none` so `elementFromPoint` resolves the drop target beneath it.
//
// Every ghost, tab or pane, is framed by the typed accent box (AsciiCellEdges), the same box a drop cue draws.
//
// GHOST_MAX_W clamp arithmetic stays in App.tsx — it reads the live drag state (grabDX/grabDY,
// the descriptor's width); this component receives already-resolved pixel numbers and only draws.
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import Text from '../ui/Text'
import styles from './DragGhost.module.css'

export function DragGhost(props: {
    label: string
    x: number
    y: number
    width: number
}) {
    return (
        <div
            class={styles['drag-ghost']}
            style={{
                left: `${props.x}px`,
                top: `${props.y}px`,
                width: `${props.width}px`,
            }}
        >
            <Text as="span" inherit class={styles['drag-ghost-label']}>
                {props.label}
            </Text>
            <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} ink="accent" />
        </div>
    )
}
