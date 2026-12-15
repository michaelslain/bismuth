import { children, createEffect, Show, type Component, type JSX } from 'solid-js'
import PlainButton from '../ui/PlainButton'
import DashRule from '../ui/DashRule'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import CardMarkdown from './CardMarkdown'
import styles from './FlipCard.module.css'

export type FlipCardProps = {
    /** True once the answer is showing. A click while revealed does nothing: the deck advances
     *  by grading, which mounts a fresh card. */
    revealed: boolean
    /** Click, or Enter/Space while the card has focus (it is a real button). */
    onReveal: () => void
    /** Rendered markdown for the question. */
    promptHtml: string
    /** Rendered markdown for the answer, shown under the `---` once revealed. */
    answerHtml: string
    /** The per-card actions (edit / reset / delete), a quiet row above the card's top-right
     *  corner. They sit OUTSIDE the reveal button, since a control inside another control is not
     *  valid. */
    actions?: JSX.Element
    class?: string
}

/**
 * The flashcard: a typed `+ - - +` box with no fill, the same box a board's cards use. The question
 * stays where it is; revealing steps it back to muted ink and sets the answer under a `---`, so the
 * answer is the one bright thing on the card. The box is a `PlainButton` that reveals.
 */
const FlipCard: Component<FlipCardProps> = props => {
    const actions = children(() => props.actions)
    // The answer mounts only on reveal; fetch its images now so they do not shift it as they land.
    // The card is not always remounted for the next card, so this follows `answerHtml`.
    const preloading = new Set<HTMLImageElement>()
    createEffect(() => {
        const tpl = document.createElement('template')
        tpl.innerHTML = props.answerHtml
        for (const src of tpl.content.querySelectorAll('img')) {
            const img = new Image()
            img.onload = img.onerror = () => preloading.delete(img)
            preloading.add(img)
            img.src = src.src
        }
    })
    return (
        <div class={`${styles.host} ${styles['card-appear']} ${props.class ?? ''}`}>
            <Show when={actions()}>
                <div class={styles['card-actions']}>{actions()}</div>
            </Show>
            <PlainButton
                class={styles.card}
                aria-pressed={props.revealed}
                data-revealed={props.revealed || undefined}
                data-flip-card
                onClick={() => {
                    if (!props.revealed) props.onReveal()
                }}
            >
                <CardMarkdown
                    class={`${styles['card-md']} ${styles.prompt}`}
                    face="front"
                    html={props.promptHtml}
                />
                <Show when={props.revealed}>
                    <DashRule class={styles.rule} />
                    <CardMarkdown
                        class={`${styles['card-md']} ${styles.answer}`}
                        face="back"
                        html={props.answerHtml}
                    />
                </Show>
                <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
            </PlainButton>
        </div>
    )
}

export default FlipCard
