import { closeCompletion, completionStatus } from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'
import { createEffect, createSignal, on, onCleanup, onMount, Show, type Component } from 'solid-js'
import AnchoredPopover from '../ui/AnchoredPopover'
import Popover from '../ui/Popover'
import Text from '../ui/Text'
import { tryRenderMath } from './katexLoader'
import { createLatexInput, enterLatexInput, syncLatexInput } from './latexInput'
import { mathErrorText } from './mathError'
import { MATH_ERROR_DELAY_MS } from './mathResult'
import styles from './MathBox.module.css'

export type MathBoxProps = {
    /** The typeset formula the box sits under. */
    anchor: () => HTMLElement | undefined
    /** The formula's LaTeX, without its `$`. */
    tex: string
    /** A display formula: the box takes several lines. */
    multiline?: boolean
    /** Where the caret goes, as an offset in the LaTeX. A new value moves it. */
    at: number
    /** A character to type on opening. */
    typed?: string
    onChange: (tex: string) => void
    /** Enter, Escape, `$`, or the caret walking out of an end. */
    onLeave: (side: 'before' | 'after') => void
    /** Focus went somewhere else. */
    onBlur: () => void
    /** Merged onto the box. */
    class?: string
}

/** The LaTeX of the inline formula being edited, in the app's popover under the typeset formula. */
const MathBox: Component<MathBoxProps> = props => {
    let host!: HTMLDivElement
    let input: EditorView | undefined
    const [error, setError] = createSignal('')

    onMount(() => {
        input = createLatexInput({
            parent: host,
            tex: props.tex,
            multiline: props.multiline,
            onChange: tex => props.onChange(tex),
            onLeave: side => props.onLeave(side),
            onBlur: () => props.onBlur(),
        })
        enterLatexInput(input, props.at, props.typed)
    })
    onCleanup(() => input?.destroy())

    createEffect(on(() => props.tex, tex => input && syncLatexInput(input, tex), { defer: true }))
    createEffect(on(() => props.at, at => input && enterLatexInput(input, at), { defer: true }))

    // Half-typed LaTeX is broken on most keys, so the reason waits for a pause.
    createEffect(() => {
        const tex = props.tex
        setError('')
        const timer = setTimeout(() => {
            const out = tex.trim() ? tryRenderMath(tex, !!props.multiline) : null
            if (out && 'error' in out) setError(mathErrorText(out.error))
        }, MATH_ERROR_DELAY_MS)
        onCleanup(() => clearTimeout(timer))
    })

    const dismiss = () => {
        if (input && completionStatus(input.state) === 'active') closeCompletion(input)
        else props.onLeave('after')
    }
    return (
        <AnchoredPopover
            open
            anchor={props.anchor}
            backdropClass={styles.through}
            onAnchorPress={() => {}}
            onDismiss={dismiss}
        >
            <Popover class={`${styles.box}${props.class ? ` ${props.class}` : ''}`}>
                <div ref={host} data-math-box />
                <Show when={error()}>
                    <Text as="div" size="ui" tone="muted" role="status">
                        {error()}
                    </Text>
                </Show>
            </Popover>
        </AnchoredPopover>
    )
}

export default MathBox
