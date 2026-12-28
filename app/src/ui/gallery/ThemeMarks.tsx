// Story kit: every theme's iridescent bismuth side by side, each in a frame wearing that theme.
import { For, type Component } from 'solid-js'
import styles from './ThemeMarks.module.css'

const THEMES = ['ink', 'paper', 'cathode', 'riso', 'blueprint', 'chalkboard']
const ThemeMarks: Component = () => (
    <div class={styles.sheet}>
        <For each={THEMES}>{t => <iframe class={styles.frame} title={t} src={`iframe.html?id=design-system-thememark--one-theme&viewMode=story&args=theme:${t}&globals=theme:${t}`} />}</For>
    </div>
)

export default ThemeMarks
