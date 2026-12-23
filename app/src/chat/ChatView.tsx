// app/src/chat/ChatView.tsx
// The chat TAB (`::chat:<id>`) — a VISUAL Claude Code. A thin composition over the session registry:
// the `/chat` WebSocket, transcript, draft, queue and every picker's state live in
// `chat/chatSession.ts` (one session per retained chat id, kept alive by App's
// `retainChatSessions` effect — see chat/chatSessions.ts), so this view is disposable. It renders
// INLINE in PaneContent; a tab or pane switch unmounts it while the session, its streaming turn and
// its draft carry on in the registry. Nothing here opens a socket or holds conversation state.
//
// Composition, top to bottom: the tinted drop-target host → `ChatHeader` (title crumb + readouts
// only) → `chat/ChatSessionBody` (variant "pane": the setup/refusal gate, the transcript with its
// greeting centred in the 680px reading column when empty, the history panel, and the shared composer
// bar with `ChatControls` as its quiet `below` row). The one frame before App's effect has retained
// this chat's session renders the header-less shell: the body with `session={undefined}`, which
// hands anything typed to the session the moment it arrives. Composer focus is the body's job.
import { Show, type JSX } from 'solid-js'
import styles from './ChatView.module.css'
import EmptyState from '../ui/EmptyState'
import DropCue from '../ui/DropCue'
import InlineCode from '../ui/InlineCode'
import ChatHeader from './ChatHeader'
import ChatTurnColumn from './ChatTurnColumn'
import ChatSessionBody from './ChatSessionBody'
import { createChatDropTarget } from './createChatDropTarget'
import { chatSession } from './chatSessions'
import { chatColor } from './chatColors'
import { chatTitle, resolveChatHeaderTitle } from './chatTitles'
import { chatPersonaName } from '../daemon/daemonIdentityLogic'
import { personaLabel } from './chatPersona'
import { resolveChatProvider } from './chatProvider'
import { browserStorage, readProviderChoice } from './chatSessionPrefs'
import { installedBackendIds } from './agentAvailability'
import { settings } from '../settings'
import { chatOrigin, chatOriginIcon } from './chatOrigin'
import { chatBusy, chatComposing, chatSpeaking } from './chatActivity'
import { chatAvatarMood } from './chatAvatar'
import type { NoteCandidate } from '../editor/wikilink'
import type { MemoryCandidate } from '../../../core/src/memoryRef'

export type ChatViewProps = {
    /** The bare chat id (no `::chat:` prefix) — the registry key of this tab's session. */
    chatId: string
    /** The chat's own name (`/rename`), else the name of a tab it fills alone; never a split tab's name. */
    tabName?: () => string | undefined
    noteNames: () => NoteCandidate[]
    memoryNames: () => MemoryCandidate[]
    tagNames: () => string[]
}

export function ChatView(props: ChatViewProps): JSX.Element {
    let host: HTMLDivElement | undefined
    const session = () => chatSession(props.chatId)
    // The bot's crystal on the transcript's lowest assistant row animates by this chat's liveness.
    const avatarMood = () =>
        chatAvatarMood({
            busy: chatBusy(props.chatId),
            speaking: chatSpeaking(props.chatId),
            composing: chatComposing(props.chatId),
        })
    const drop = createChatDropTarget(
        () => props.chatId,
        () => host,
    )

    // Before the session exists, resolve the provider the way the session will (tab choice, then
    // chat.provider, then the first installed agent), so the name never flips and is never Claude
    // by default.
    const provider = () =>
        resolveChatProvider(
            readProviderChoice(browserStorage(), props.chatId),
            settings.chat.provider,
            installedBackendIds(),
        ).provider
    const persona = () =>
        session()?.persona() ?? personaLabel(chatPersonaName(), provider())
    // The chat's name (or its solo tab's name), else the session's backend title, else the daemon
    // persona / "Chat".
    const title = () =>
        resolveChatHeaderTitle(
            props.tabName?.(),
            chatTitle(props.chatId),
            chatPersonaName() ?? 'Chat',
        )

    return (
        <div
            class={styles.chatTab}
            ref={host}
            // Per-chat pane tint: expose the chosen colour as --chat-tint and mark the host; the
            // whole recipe (pane wash, surfaces, borders) is ChatView.module.css's
            // `.chatTab[data-chat-tint]`, so the colour is set here and styled in one place.
            data-chat-tint={chatColor(props.chatId)}
            style={
                chatColor(props.chatId)
                    ? { '--chat-tint': chatColor(props.chatId) }
                    : undefined
            }
            onDragOver={drop.onDragOver}
            onDragLeave={drop.onDragLeave}
            onDrop={drop.onDrop}
        >
            <DropCue active={drop.dragActive()} />
            <Show when={session()}>
                {s => (
                    <ChatHeader
                        title={title()}
                        originIcon={
                            s().isPrivate()
                                ? 'EyeSlash'
                                : chatOriginIcon(chatOrigin(props.chatId))
                        }
                        session={s()}
                    />
                )}
            </Show>
            <ChatSessionBody
                variant="pane"
                session={session()}
                chatId={props.chatId}
                placeholder={`Message ${persona()}`}
                persona={persona()}
                avatarMood={avatarMood()}
                empty={
                    <ChatTurnColumn>
                        <EmptyState>
                            Ask {persona()} anything about your vault. Run any{' '}
                            <InlineCode>/command</InlineCode>, watch tool calls
                            and thinking, and approve tool use inline.
                        </EmptyState>
                    </ChatTurnColumn>
                }
                noteNames={props.noteNames}
                memoryNames={props.memoryNames}
                tagNames={props.tagNames}
            />
        </div>
    )
}

export default ChatView
