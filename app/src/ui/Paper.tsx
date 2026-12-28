// The paper under the page, mounted once by a shell: blueprint's 16px grid, a board's grain, or nothing.
// It draws nothing where it stands (paperTiles.ts lays one sheet behind the whole window); a surface
// that paints the page's own colour shows it by listing `var(--paper-layer)` in its `background`.
import { createEffect, onCleanup, type Component } from 'solid-js'
import { themeEpoch } from '../themeEpoch'
import { wearPaper, type PaperKind } from './paperTiles'
import styles from './Paper.module.css'

const Paper: Component<{
    /** The theme's paper (`lookOf(theme).paper`). */
    kind: PaperKind
}> = props => {
    createEffect(() => {
        // the ink is a theme token, so it is painted again each time the theme's variables are applied
        themeEpoch()
        onCleanup(wearPaper(props.kind, styles.sheet!))
    })
    return null
}

export default Paper
