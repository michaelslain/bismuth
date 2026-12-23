// app/src/ui/MessageBox.tsx
// The outlined box you write a message in: the field, and its send control at the trailing edge on
// the field's last line. The chat's composer and an inbox page's reply are both this box, so writing
// to the ai looks the same everywhere. The caller owns the field and the control.
import type { Component, JSX } from 'solid-js'
import styles from './MessageBox.module.css'

export type MessageBoxProps = {
    /** The field, and anything that sits with it (attachments, an autocomplete popover). */
    children: JSX.Element
    /** The trailing control: send, or stop. */
    action: JSX.Element
    onPointerDown?: (e: PointerEvent) => void
    onFocusIn?: (e: FocusEvent) => void
    class?: string
}

const MessageBox: Component<MessageBoxProps> = props => (
    <div
        class={`${styles['message-box']} ${props.class ?? ''}`}
        onPointerDown={e => props.onPointerDown?.(e)}
        onFocusIn={e => props.onFocusIn?.(e)}
        data-testid="message-box"
    >
        {props.children}
        <div class={styles.action}>{props.action}</div>
    </div>
)

export default MessageBox
