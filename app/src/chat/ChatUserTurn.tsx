// app/src/chat/ChatUserTurn.tsx — ChatUserTurn.module.css is the ONLY importer.
// One user turn: the "you" label (+ a queued note, and a cancel while held), the prose bubble, and any
// sent images. Extracted verbatim in markup/behaviour from ChatView.tsx's transcript list render
// (the fallback branch of its role Show chain).
import { createSignal, For, Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import ChatTurnColumn from './ChatTurnColumn'
import ChatTurnLabel from './ChatTurnLabel'
import ChatTextBubble from './ChatTextBubble'
import type { UserItem } from './chatTranscriptLogic'
import styles from './ChatUserTurn.module.css'
import CloseButton from '../ui/CloseButton'
import Collapsible from '../ui/Collapsible'
import { chatTurnPreview } from './chatTurnPreview'
import ChatSkillToken from './ChatSkillToken'
import { splitLeadingSkill } from './chatSlashCommands'

// A turn sent this recently, when it mounts, is the one the person just submitted: its skill ripples.
// Anything older is history being shown again (a reload, a tab switch) and stays still.
const FRESH_MS = 1500

export type ChatUserTurnProps = {
    item: UserItem
    onCancelQueued: (queueId: string) => void
    /** Right-click a prose bubble → Reply/Copy — the transcript owns the actual menu. */
    onBubbleContextMenu: (e: MouseEvent, text: string) => void
    class?: string
}

const ChatUserTurn: Component<ChatUserTurnProps> = props => {
    const [open, setOpen] = createSignal(true)
    const split = () => splitLeadingSkill(props.item.text)
    const emanate =
        !!props.item.sentAt && Date.now() - props.item.sentAt < FRESH_MS
    return (
        <ChatTurnColumn class={`${styles['chat-msg']} ${props.class ?? ''}`}>
            <ChatTurnLabel
                label="you"
                fold={{
                    open: open(),
                    onToggle: () => setOpen(!open()),
                    preview: chatTurnPreview(props.item.text),
                }}
                trailing={
                    <Show when={props.item.queued}>
                        <Text as="span" size="micro" tone="muted">
                            queued
                        </Text>
                        {/* A held turn can be called back; one already sent mid-turn cannot. */}
                        <Show when={props.item.queueId}>
                            {queueId => (
                                <CloseButton
                                    label="Cancel queued message"
                                    class={styles['chat-queued-cancel']}
                                    onClick={() =>
                                        props.onCancelQueued(queueId())
                                    }
                                />
                            )}
                        </Show>
                    </Show>
                }
            />
            <Collapsible open={open()} gutter>
                <ChatTextBubble
                    text={split().rest}
                    copyText={props.item.text}
                    lead={
                        <Show when={split().skill}>
                            {skill => (
                                <ChatSkillToken
                                    name={skill()}
                                    emanate={emanate}
                                    class={styles['chat-skill']}
                                />
                            )}
                        </Show>
                    }
                    role="user"
                    muted={!!props.item.queued}
                    onContextMenu={e =>
                        props.onBubbleContextMenu(e, props.item.text)
                    }
                />
                <Show when={props.item.images?.length}>
                    <div class={styles['chat-user-images']}>
                        <For each={props.item.images}>
                            {src => (
                                <img
                                    class={styles['chat-user-image']}
                                    src={src}
                                    alt="attachment"
                                />
                            )}
                        </For>
                    </div>
                </Show>
            </Collapsible>
        </ChatTurnColumn>
    )
}

export default ChatUserTurn
