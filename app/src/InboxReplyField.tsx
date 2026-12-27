// app/src/InboxReplyField.tsx
// The reply box at the end of an inbox page's conversation: the same message box the chat has, with
// its send control. What you type takes the messages' own face; the box grows a line at a time. The
// confirm key (`ui-confirm`, Enter by default) sends and Shift+Enter is a new line. The daemon reads
// the reply and presses the button it means, or asks a question back (core's replyToPage).
import { createEffect, createUniqueId, on, onCleanup, onMount, type Component } from 'solid-js'
import { createStore } from 'solid-js/store'
import TextInput from './ui/TextInput'
import IconButton from './ui/IconButton'
import MessageBox from './ui/MessageBox'
import { isConfirmKey } from './ui/widgetKeys'
import styles from './InboxReplyField.module.css'

export type InboxReplyFieldProps = {
    placeholder: string
    disabled?: boolean
    /** Where the unsent text is kept: a field mounted again under the same key still holds it. */
    draftKey?: string
    /** Put the caret in the field when it appears, unless something else holds focus. */
    autofocus?: boolean
    /** Resolving false means not sent, and the field keeps the text. */
    onSubmit: (text: string) => void | boolean | Promise<void | boolean>
    class?: string
}

/** Rows the field grows to before it scrolls. */
const MAX_ROWS = 8

// Outside the component: a page that changes under the field mounts it again.
const [drafts, setDrafts] = createStore<Record<string, string>>({})

const InboxReplyField: Component<InboxReplyFieldProps> = props => {
    const ownKey = createUniqueId()
    const key = () => props.draftKey ?? ownKey
    const text = () => drafts[key()] ?? ''
    let root!: HTMLDivElement
    let field: HTMLTextAreaElement | undefined

    // Grow with the text, a line at a time, up to MAX_ROWS; then scroll inside. A field that is not
    // on the page yet measures 0 and keeps its own one-row height until the observer below fits it.
    const fit = () => {
        if (!field) return
        field.style.height = 'auto'
        if (field.scrollHeight === 0) return
        const line = parseFloat(getComputedStyle(field).lineHeight) || 20
        field.style.height = `${Math.min(field.scrollHeight, line * MAX_ROWS)}px`
    }

    // Fires when the field first gets a size (its pane can be built before it is shown) and when a
    // new width wraps the text differently.
    let width = 0
    const sized = new ResizeObserver(() => {
        if (root.clientWidth === width) return
        width = root.clientWidth
        fit()
    })
    const takeFocus = () => {
        const held = document.activeElement
        if (!held || held === document.body) field?.focus({ preventScroll: true })
    }
    onMount(() => {
        sized.observe(root)
        if (props.autofocus) takeFocus()
    })
    onCleanup(() => sized.disconnect())

    // Another page shown in the same field brings its own unsent text.
    createEffect(on(key, () => queueMicrotask(fit), { defer: true }))

    const send = async () => {
        const t = text().trim()
        if (!t || props.disabled) return
        const sentFrom = key()
        if ((await props.onSubmit(t)) === false) {
            // disabled while it was sending, which dropped the caret
            takeFocus()
            return
        }
        setDrafts(sentFrom, '')
        queueMicrotask(fit)
    }

    return (
        <div ref={root} class={props.class} data-testid="inbox-composer">
            <MessageBox
                action={
                    <IconButton
                        icon="Send"
                        label="Send reply"
                        keybinding="ui-confirm"
                        disabled={props.disabled || !text().trim()}
                        onClick={() => void send()}
                    />
                }
            >
                <TextInput
                    multiline
                    plain
                    checkSpelling
                    rows={1}
                    ref={el => {
                        field = el
                        queueMicrotask(fit)
                    }}
                    class={styles.input}
                    value={text()}
                    onInput={v => {
                        setDrafts(key(), v)
                        fit()
                    }}
                    placeholder={props.placeholder}
                    disabled={props.disabled}
                    aria-label="reply to this page"
                    data-testid="inbox-reply-input"
                    onKeyDown={e => {
                        if (isConfirmKey(e) && !e.isComposing) {
                            e.preventDefault()
                            void send()
                        }
                    }}
                />
            </MessageBox>
        </div>
    )
}

export default InboxReplyField
