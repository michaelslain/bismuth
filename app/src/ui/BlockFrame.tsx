import { Show, type Component, type JSX } from 'solid-js'
import IconButton from './IconButton'
import AsciiCellEdges from './ascii/AsciiCellEdges'
import Text from './Text'
import styles from './BlockFrame.module.css'

export type BlockFrameProps = {
    /** Named above the content, inside the frame when there is one. */
    title?: string
    /** Type a dashed frame around the content. */
    frame?: boolean
    /** Show the block's source: draws an edit button in the corner while the pointer or the focus is
     *  on the block. For a block with no toolbar to hold one. */
    onEdit?: () => void
    class?: string
    children?: JSX.Element
}

/** The box a block on a page sits in: an optional title line and an optional typed frame. With
 *  neither it adds nothing around its children. */
const BlockFrame: Component<BlockFrameProps> = props => (
    <div class={`${styles.block} ${props.class ?? ''}`} classList={{ [styles.framed!]: !!props.frame }}>
        <Show when={props.title}>
            <Text as="div" size="ui" class={styles.title}>
                {props.title}
            </Text>
        </Show>
        <Show when={props.onEdit}>
            <div class={styles.edit} classList={{ [styles.inside!]: !!props.title || !!props.frame }}>
                <IconButton icon="Code" label="Edit source" size="sm" onClick={() => props.onEdit?.()} />
            </div>
        </Show>
        {props.children}
        <Show when={props.frame}>
            <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
        </Show>
    </div>
)

export default BlockFrame
