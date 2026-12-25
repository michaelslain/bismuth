// app/src/editor/FindHint.tsx
// What `.settings` shows in the corner its find bar opens in: the key that finds a setting. Click it for
// the same.
import { Show, type Component } from 'solid-js'
import Kbd from '../ui/ascii/Kbd'
import TextButton from '../ui/TextButton'
import styles from './FindHint.module.css'

export type FindHintProps = {
    /** The `find` keybinding; empty when it has none. */
    combo: string
    /** Draw the keys of a platform other than the running one. */
    mac?: boolean
    onOpen: () => void
}

const FindHint: Component<FindHintProps> = props => (
    <TextButton
        quiet
        class={styles.hint}
        // the caret stays where it is until the bar takes it
        onMouseDown={e => e.preventDefault()}
        onClick={() => props.onOpen()}
    >
        <Show when={props.combo}>
            <Kbd class={styles.keys} combo={props.combo.split(',')[0]!.trim()} mac={props.mac} />
        </Show>
        find a setting
    </TextButton>
)

export default FindHint
