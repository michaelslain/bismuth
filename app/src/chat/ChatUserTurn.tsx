// app/src/chat/ChatUserTurn.tsx — ChatUserTurn.module.css is the ONLY importer.
// One user turn: the "you" label (+ a queued note, and a cancel while held), the prose bubble, and any
// sent images. A leading slash command is drawn inline in the interface font (editor/skillMarks.ts),
// and a just-sent one sends its wave (ChatSkillEmanate). One naming no real command is drawn in the
// danger voice and sends none; a pasted path is never a command (chatSlashCommands.ts). Extracted verbatim in markup/behaviour from ChatView.tsx's transcript list render
// (the fallback branch of its role Show chain).
import {
    createSignal,
    For,
    onCleanup,
    onMount,
    Show,
    type Component,
} from 'solid-js'
import Text from '../ui/Text'
import PlainButton from '../ui/PlainButton'
import { openDrawnImage } from '../ui/openImage'
import ChatTurnColumn from './ChatTurnColumn'
import ChatTurnLabel from './ChatTurnLabel'
import ChatTextBubble from './ChatTextBubble'
import type { UserItem } from './chatTranscriptLogic'
import styles from './ChatUserTurn.module.css'
import CloseButton from '../ui/CloseButton'
import Collapsible from '../ui/Collapsible'
import { chatTurnPreview } from './chatTurnPreview'
import ChatSkillEmanate from './ChatSkillEmanate'
import {
    splitLeadingSkill,
    type SlashCommandState,
} from './chatSlashCommands'

// A turn sent this recently, when it mounts, is the one the person just submitted: its skill ripples.
// Anything older is history being shown again (a reload, a tab switch) and stays still.
const FRESH_MS = 1500

export type ChatUserTurnProps = {
    item: UserItem
    onCancelQueued: (queueId: string) => void
    /** Right-click a prose bubble → Reply/Copy — the transcript owns the actual menu. */
    onBubbleContextMenu: (e: MouseEvent, text: string) => void
    /** Whether a command names a real one (chatSlashCommands.ts's `slashCommandState`); null or
     *  absent while that cannot be told, which draws it as a skill. */
    commandState?: (name: string) => SlashCommandState | null
    class?: string
}

const ChatUserTurn: Component<ChatUserTurnProps> = props => {
    const [open, setOpen] = createSignal(true)
    const skill = () => splitLeadingSkill(props.item.text).skill
    const unknown = () => {
        const name = skill()
        return !!name && props.commandState?.(name) === 'unknown'
    }
    const knownSkills = () => (skill() && !unknown() ? [skill()!] : [])
    const unknownSkills = () => (unknown() ? [skill()!] : [])
    const emanate =
        !!props.item.sentAt && Date.now() - props.item.sentAt < FRESH_MS
    // The command the message just sent leads with, once its prose view has drawn it: the wave's
    // source. The prose view mounts its marks a frame or more after the turn, so watch for it.
    let root!: HTMLDivElement
    const [waveFrom, setWaveFrom] = createSignal<HTMLElement>()
    onMount(() => {
        if (!emanate || !skill() || unknown()) return
        const find = () => root.querySelector<HTMLElement>('[data-skill]')
        const found = find()
        if (found) return setWaveFrom(found)
        const watch = new MutationObserver(() => {
            const el = find()
            if (!el) return
            watch.disconnect()
            setWaveFrom(el)
        })
        watch.observe(root, { childList: true, subtree: true })
        onCleanup(() => watch.disconnect())
    })
    return (
        <ChatTurnColumn
            ref={root}
            class={`${styles['chat-msg']} ${props.class ?? ''}`}
        >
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
                    text={props.item.text}
                    skills={knownSkills()}
                    unknownSkills={unknownSkills()}
                    skillFace="ui"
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
                                <PlainButton
                                    class={styles['chat-user-image-button']}
                                    aria-label="Open image"
                                    onClick={e => openDrawnImage(e.currentTarget.querySelector('img')!, '')}
                                >
                                    <img
                                        class={styles['chat-user-image']}
                                        src={src}
                                        alt="attachment"
                                    />
                                </PlainButton>
                            )}
                        </For>
                    </div>
                </Show>
            </Collapsible>
            <Show when={waveFrom()}>
                {el => <ChatSkillEmanate from={el()} />}
            </Show>
        </ChatTurnColumn>
    )
}

export default ChatUserTurn
