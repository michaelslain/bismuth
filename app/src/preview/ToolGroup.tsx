// app/src/preview/ToolGroup.tsx
// One run of icons in the reading bar (preview/ReadingTools): the unit that leaves a narrow bar as
// one. Tag it `data-bar-drop="N"` + `data-bar-menu-label` to let ui/ViewBar move it into `[≡]`.
import type { Component, JSX } from 'solid-js'
import styles from './ToolGroup.module.css'

export type ToolGroupProps = {
    /** The run is words (`transcribe 3 pages`), which bring no bracket room of their own. */
    words?: boolean
    className?: string
    'data-testid'?: string
} & Pick<JSX.HTMLAttributes<HTMLDivElement>, 'children'> & {
        'data-bar-drop'?: string
        'data-bar-menu-label'?: string
    }

const ToolGroup: Component<ToolGroupProps> = props => (
    <div
        class={`${styles.group} ${props.words ? styles.words : ''} ${props.className ?? ''}`}
        data-testid={props['data-testid']}
        data-bar-drop={props['data-bar-drop']}
        data-bar-menu-label={props['data-bar-menu-label']}
    >
        {props.children}
    </div>
)

export default ToolGroup
