// app/src/jot/JotField.tsx
// The field a thought is typed into: the app's prompt line (ui/PromptInput). Enter files it; a
// thought that could not be saved stays in the field, with the reason under it.
import { createSignal, onCleanup, onMount, Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import PromptInput from '../ui/PromptInput'
import { isConfirmKey, isDismissKey } from '../ui/widgetKeys'
import { serverErrorText } from '../serverError'
import styles from './JotField.module.css'

export type JotFieldProps = {
    /** Save the text. Rejects, with the reason in words, when it could not be saved. */
    onFile: (text: string) => Promise<void>
    /** Called once the text is saved, unless the panel was put away or typed in meanwhile. */
    onFiled?: () => void
    onCancel: () => void
    class?: string
}

const JotField: Component<JotFieldProps> = props => {
    const [text, setText] = createSignal('')
    const [state, setState] = createSignal<'typing' | 'saving' | 'failed'>('typing')
    const [reason, setReason] = createSignal('')
    let input: HTMLInputElement | undefined
    /** Counts the times the window lost focus, so a save that ends after it knows. */
    let blurs = 0

    onMount(() => {
        // The panel's window stays loaded between uses, so the field takes focus each time it opens.
        const focus = () => input?.focus()
        const away = () => {
            blurs++
        }
        focus()
        window.addEventListener('focus', focus)
        window.addEventListener('blur', away)
        onCleanup(() => {
            window.removeEventListener('focus', focus)
            window.removeEventListener('blur', away)
        })
    })

    const file = async () => {
        const typed = text()
        const value = typed.trim()
        if (value === '' || state() === 'saving') return
        setState('saving')
        const blursBefore = blurs
        try {
            await props.onFile(value)
        } catch (e) {
            setReason(serverErrorText(e))
            setState('failed')
            return
        }
        // Only what was filed leaves the field, so it is never filed twice: words typed while it was
        // saving stay.
        const typedSince = text().trim() !== value
        if (!typedSince) setText('')
        else if (text().startsWith(typed)) setText(text().slice(typed.length).trimStart())
        setState('typing')
        // Put away while saving: the panel stays away.
        if (!typedSince && blurs === blursBefore) props.onFiled?.()
    }

    return (
        <div class={props.class}>
            <PromptInput
                ref={el => (input = el)}
                aria-label="Jot a thought"
                placeholder="Jot a thought"
                value={text()}
                onInput={v => {
                    setText(v)
                    if (state() !== 'saving') setState('typing')
                }}
                onKeyDown={e => {
                    if (isDismissKey(e)) {
                        e.preventDefault()
                        props.onCancel()
                    } else if (isConfirmKey(e)) {
                        e.preventDefault()
                        void file()
                    }
                }}
            />
            <Show when={state() === 'failed'}>
                <Text as="div" size="ui" tone="danger" role="alert" class={styles.failed}>
                    not saved, press enter to try again
                    <Show when={reason()}>
                        <Text size="ui" tone="muted" class={styles.reason}>
                            {reason()}
                        </Text>
                    </Show>
                </Text>
            </Show>
        </div>
    )
}

export default JotField
