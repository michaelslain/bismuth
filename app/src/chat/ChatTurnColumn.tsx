// app/src/chat/ChatTurnColumn.tsx — the ONLY importer of ChatTurnColumn.module.css (was stated
// backwards: "ChatTurnColumn.module.css is the ONLY importer", as if the stylesheet imported the
// component rather than the other way around).
// The centred, max-width-680px reading column shared by every row ChatTranscript renders (a user
// turn, an assistant turn, a system note, the awaiting-reply row, a per-turn error). Extracted
// because that 680px/centred rule was copy-pasted verbatim into four sibling stylesheets
// (ChatUserTurn/ChatAssistantTurn/ChatSystemNote/ChatTranscript) — the "shared stylesheet means a
// missing component" case. Owns ONLY the width/centering; callers still bring their own
// flex-direction/gap/color via `class`.
import type { Component, JSX } from 'solid-js'
import styles from './ChatTurnColumn.module.css'

export type ChatTurnColumnProps = {
    children: JSX.Element
    class?: string
    classList?: Record<string, boolean>
    ref?: HTMLDivElement | ((el: HTMLDivElement) => void)
}

const ChatTurnColumn: Component<ChatTurnColumnProps> = props => {
    return (
        <div
            ref={props.ref}
            class={`${styles['chat-turn-column']} ${props.class ?? ''}`}
            classList={props.classList}
        >
            {props.children}
        </div>
    )
}

export default ChatTurnColumn
