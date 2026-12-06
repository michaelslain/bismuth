// app/src/bases/FlipNav.tsx
// Under text or side by side read a page at a time: the page before, where you are, the page after.
// The page keys do the same; this is the way to flip without them, and the number takes a typed page.
import type { Component } from 'solid-js'
import IconButton from '../ui/IconButton'
import PageReadout from '../preview/PageReadout'
import styles from './FlipNav.module.css'

export type FlipNavProps = {
    /** The page shown, from 1. */
    page: number
    pages: number
    onStep: (dir: 1 | -1) => void
    /** Go to a page, from 0, typed into the page number. */
    onGo: (index: number) => void
    /** What the readout says at rest, in place of `p. N / M` (`ch. 3 / 12` for an epub). */
    label?: () => string
    class?: string
}

const FlipNav: Component<FlipNavProps> = props => (
    <div class={`${styles.nav} ${props.class ?? ''}`} data-flip-nav>
        <IconButton icon="ChevronLeft" label="previous page" disabled={props.page <= 1} onClick={() => props.onStep(-1)} />
        <PageReadout class={styles.where} current={() => props.page - 1} count={() => props.pages} onGo={props.onGo} label={props.label} />
        <IconButton icon="ChevronRight" label="next page" disabled={props.page >= props.pages} onClick={() => props.onStep(1)} />
    </div>
)

export default FlipNav
