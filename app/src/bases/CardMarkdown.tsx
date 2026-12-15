import type { Component } from 'solid-js'
import { createTypedTables } from '../ui/table/typeTables'
import { createDrawnDiagrams } from '../editor/drawDiagrams'

export type CardMarkdownProps = {
    /** Rendered (sanitised) markdown HTML. */
    html: string
    /** The caller's type classes: the card's prose rules live in its own stylesheet. */
    class?: string
    /** Which side of the card this is, the `data-face` hook stories and tests read. */
    face: 'front' | 'back'
}

/** A flashcard side's rendered markdown, with typed tables and drawn diagrams laid out as a note's. */
const CardMarkdown: Component<CardMarkdownProps> = props => (
    <div
        class={props.class}
        data-face={props.face}
        ref={el => {
            createTypedTables(
                () => el,
                () => props.html,
            )
            createDrawnDiagrams(
                () => el,
                () => props.html,
            )
        }}
        innerHTML={props.html}
    />
)

export default CardMarkdown
