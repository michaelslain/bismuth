import { For, type Component } from 'solid-js'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import { clip } from './nestedMap'
import styles from './GraphPath.module.css'

const NAME_MAX = 20

export type GraphPathProps = {
    /** The groups gone into, outermost first. */
    names: string[]
    /** Go back to the group at `depth` steps in; 0 is all groups. */
    onGo: (depth: number) => void
}

/** The way back out of a group, written as a path: `all groups / kitchen / Bread`. A click on a step
 *  goes back to it. */
const GraphPath: Component<GraphPathProps> = props => {
    const step = (name: string, depth: number) => (
        <PlainButton class={styles.step} onClick={() => props.onGo(depth)}>
            {clip(name, NAME_MAX)}
        </PlainButton>
    )
    return (
        <Text as="div" size="ui" tone="muted" class={styles.path} role="navigation" aria-label="Groups gone into">
            {step('all groups', 0)}
            <For each={props.names}>
                {(name, i) => (
                    <>
                        <Text as="span" size="inherit" tone="faint" aria-hidden="true">
                            /
                        </Text>
                        {i() < props.names.length - 1 ? (
                            step(name, i() + 1)
                        ) : (
                            <Text as="span" size="inherit">
                                {clip(name, NAME_MAX)}
                            </Text>
                        )}
                    </>
                )}
            </For>
        </Text>
    )
}

export default GraphPath
