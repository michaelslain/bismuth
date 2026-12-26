// app/src/jot/JotField.tsx
// The field a thought is typed into: the app's prompt line (ui/PromptInput). Enter files it and
// the field says where it went; a thought that could not be saved stays in the field.
import { createSignal, onCleanup, onMount, Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import PromptInput from '../ui/PromptInput'
import { isConfirmKey, isDismissKey } from '../ui/widgetKeys'
import styles from './JotField.module.css'

export type JotFieldProps = {
    /** Save the text and answer the note or folder it went to (`Inbox`). Rejects when it could not
     *  be saved. */
    onFile: (text: string) => Promise<string>
    /** Called once the text is saved, after the confirmation has been readable for a moment. */
    onFiled?: () => void
    onCancel: () => void
    class?: string
}

/** How long `filed in <place>` stays before `onFiled`. */
const FILED_MS = 900

const JotField: Component<JotFieldProps> = props => {
    const [text, setText] = createSignal('')
    const [state, setState] = createSignal<'typing' | 'saving' | 'filed' | 'failed'>('typing')
    const [place, setPlace] = createSignal('')
    let input: HTMLInputElement | undefined
    let filedTimer: ReturnType<typeof setTimeout> | undefined
    /** Counts the times the window lost focus, so a save that ends after it knows. */
    let blurs = 0

    onMount(() => {
        // The panel's window stays loaded between uses, so the field takes focus each time it opens.
        const focus = () => input?.focus()
        // A panel put away before its `filed` moment ran out opens next time ready to type, and the
        // close that moment would have made does not hide it again.
        const away = () => {
            blurs++
            clearTimeout(filedTimer)
            if (state() === 'filed') setState('typing')
        }
        focus()
        window.addEventListener('focus', focus)
        window.addEventListener('blur', away)
        onCleanup(() => {
            window.removeEventListener('focus', focus)
            window.removeEventListener('blur', away)
        })
    })
    onCleanup(() => clearTimeout(filedTimer))

    const file = async () => {
        const value = text().trim()
        if (value === '' || state() === 'saving') return
        clearTimeout(filedTimer)
        setState('saving')
        const blursBefore = blurs
        try {
            setPlace(await props.onFile(value))
        } catch {
            setState('failed')
            return
        }
        // Only what was filed leaves the field: words typed while it was saving stay.
        const typedSince = text().trim() !== value
        if (!typedSince) setText('')
        // Put away while saving: the panel opens next time ready to type, and is not hidden again.
        const putAway = blurs !== blursBefore
        setState(typedSince || putAway ? 'typing' : 'filed')
        if (typedSince || putAway) return
        filedTimer = setTimeout(() => {
            setState('typing')
            props.onFiled?.()
        }, FILED_MS)
    }

    const placeholder = () =>
        state() === 'filed' ? `filed in ${place()}` : 'Jot a thought'

    return (
        <div class={props.class}>
            <PromptInput
                ref={el => (input = el)}
                aria-label="Jot a thought"
                placeholder={placeholder()}
                value={text()}
                onInput={v => {
                    setText(v)
                    if (state() === 'saving') return
                    // Typing again cancels the close that follows a filed thought.
                    clearTimeout(filedTimer)
                    setState('typing')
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
                <Text size="ui" tone="danger" role="alert" class={styles.failed}>
                    not saved, press enter to try again
                </Text>
            </Show>
        </div>
    )
}

export default JotField
