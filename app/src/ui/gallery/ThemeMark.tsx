// Story kit: the iridescent bismuth on one theme's own background, at each size the app shows it.
import type { Component } from 'solid-js'
import DaemonCrystal from '../../daemon/DaemonCrystal'
import Text from '../Text'
import Wordmark from '../Wordmark'
import styles from './ThemeMark.module.css'

const ThemeMark: Component<{ theme: string }> = props => (
    <div class={styles.panel}>
        <Text tone="muted">{props.theme}</Text>
        <Wordmark size="hero" caret={false} />
        <div class={styles.small}>
            <Wordmark caret={false} />
            <DaemonCrystal mood="idle" />
            <Text class={styles.note}>a note about <span class="bismuth-word">bismuth</span></Text>
        </div>
    </div>
)

export default ThemeMark
