// app/src/chat/ChatAskHost.tsx
// Opens the pop-up for a question that an agent waits on, in whatever chat it is. Mount ONCE near the app root, so that it
// shows over any tab. One at a time; the others follow.
import { createMemo, onCleanup, Show, type Component } from 'solid-js'
import { isActivateKey } from '../ui/widgetKeys'
import ChatAskModal from './ChatAskModal'
import { nextAsk, SETTLE_MS, type ChatAskOf } from './chatAsk'
import type { ChatSession } from './chatSession'

export type ChatAskHostProps = {
    /** By chat id. */
    sessions: ReadonlyMap<string, Pick<ChatSession, 'asks' | 'closeAsk' | 'answerPermission'>>
    /** The name of a chat, as its tab has it. */
    nameOf: (chatId: string) => string
}

const ChatAskHost: Component<ChatAskHostProps> = props => {
    const shown = createMemo<ChatAskOf | undefined>(before =>
        nextAsk([...props.sessions].flatMap(([chatId, s]) => s.asks().map(ask => ({ chatId, ask }))), before),
    undefined, { equals: (a, b) => a?.ask === b?.ask })
    return (
        <Show when={shown()} keyed>
            {({ chatId, ask }) => {
                const openedAt = performance.now()
                let typedAt = openedAt
                const settled = (since: number) => performance.now() - since >= SETTLE_MS
                // Someone who types on: Shift+Tab lands on a button, and the next space would press it.
                const onKeyDown = (e: KeyboardEvent) => {
                    if (!isActivateKey(e)) typedAt = performance.now()
                }
                window.addEventListener('keydown', onKeyDown, true)
                onCleanup(() => window.removeEventListener('keydown', onKeyDown, true))
                const session = () => props.sessions.get(chatId)
                return (
                    <ChatAskModal
                        change={ask.change}
                        command={ask.command}
                        isUnconfirmed={ask.isUnconfirmed}
                        chat={props.nameOf(chatId)}
                        onAnswer={behavior => {
                            if (settled(typedAt)) session()?.answerPermission(ask.id, behavior, false)
                        }}
                        onClose={() => {
                            if (settled(openedAt)) session()?.closeAsk(ask.id)
                        }}
                    />
                )
            }}
        </Show>
    )
}

export default ChatAskHost
