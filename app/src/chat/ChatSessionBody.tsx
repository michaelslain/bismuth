// app/src/chat/ChatSessionBody.tsx — ChatSessionBody.tsx is the ONLY importer of
// ChatSessionBody.module.css.
// The one session body the chat tab (ChatView), the quick-ask popover and the feedback interview share: the
// setup/refusal gate, the transcript, the history dialog and the composer bar with ChatControls as
// its `below` row, wired to one ChatSession, plus the composer refocus (createComposerFocus).
//
// It renders a FRAGMENT: its pieces are flex children of whatever column the host provides (ChatView's
// tinted tab host, QuickAsk's column), so the host owns the root box, tint, header, drop
// target and gap. `session` is undefined before one exists (the one frame before App retains
// it); the composer renders in its no-session mode either way.
//
// The two hosts differ in how the pieces nest, so `variant` picks one of two layouts:
//   pane   — a gate that fills the host; the composer sits inside the gate, inset 40px; the
//            transcript is always rendered (its `empty` greeting shows when there are no items);
//            with no session an empty `pending` filler holds the transcript's place so the
//            composer sits at the bottom edge.
//   column — a compact gate (content height); the composer sits OUTSIDE the gate so a dead end
//            never hides it; the transcript is `flush` with the composer's edge and grows to
//            fill; the composer wrapper is full width.
// In both, history is a dialog (ChatHistoryModal, portaled) OVER the body, never a swap: the
// transcript and composer stay mounted underneath, so closing it returns to the chat untouched.
// A transcript with no `empty` slot is rendered only once it has items (the popover needs no
// greeting). Remaining per-host values are plain props: `persona`, `avatarMood`,
// `chatId` (the controls' pre-session fallback seed) and `composerTestId` (a test-only hook).
import { createSignal, Show, type Component, type JSX } from 'solid-js'
import type { ChatSession } from './chatSession'
import ChatTranscript from './ChatTranscript'
import { slashCommandState } from './chatSlashCommands'
import ChatComposerBar from './ChatComposerBar'
import ChatAgentList from './ChatAgentList'
import ChatControls from './ChatControls'
import ChatHistoryModal from './ChatHistoryModal'
import ChatSetupGate from './ChatSetupGate'
import { createComposerFocus } from './createComposerFocus'
import type { ComposerHandle } from './ChatComposer'
import type { NoteCandidate } from '../editor/wikilink'
import type { MemoryCandidate } from '../../../core/src/memoryRef'
import type { DaemonMood } from '../daemon/daemonCrystalModel'
import styles from './ChatSessionBody.module.css'

export type ChatSessionBodyProps = {
    /** undefined until the host has one (see the header). */
    session: ChatSession | undefined
    /** The layout the host needs — see the header. */
    variant: 'pane' | 'column'
    /** Composer placeholder: `Message <name>`. */
    placeholder: string
    /** Label for assistant turns. */
    persona: string
    /** The crystal on the transcript's lowest assistant row. */
    avatarMood?: DaemonMood
    /** Shown in the transcript when it has no items. Omit and the transcript is not rendered until
     *  it has items. */
    empty?: JSX.Element
    noteNames: () => NoteCandidate[]
    memoryNames: () => MemoryCandidate[]
    tagNames: () => string[]
    /** The chat id ChatControls seeds its disabled (no-session) row from, and the host id an
     *  assistant message's button fences press under (a host without one keeps them inert). */
    chatId?: string
    /** Show ChatControls (model // mode, then the history, private and new-chat icons) under the composer. Default true;
     *  a single-purpose chat (the feedback interview) turns it off. */
    controls?: boolean
    /** Test-only hook on the composer wrapper (column variant). */
    composerTestId?: string
}

const ChatSessionBody: Component<ChatSessionBodyProps> = props => {
    const [composer, setComposer] = createSignal<ComposerHandle>()
    createComposerFocus(() => props.session, composer)

    const column = () => props.variant === 'column'

    const transcript = (s: ChatSession) => (
        <ChatTranscript
            class={column() ? styles.transcript : undefined}
            inset={column() ? 'flush' : undefined}
            items={s.transcript}
            persona={props.persona}
            avatarMood={props.avatarMood}
            awaitingReply={s.awaitingReply()}
            turnError={s.turnError()}
            retryNote={s.retryNote()}
            empty={props.empty}
            onAnswerPermission={s.answerPermission}
            onAnswerQuestion={s.answerQuestion}
            onCancelQueued={s.cancelQueued}
            chatId={props.chatId}
            onSend={s.sendText}
            onReply={s.quoteReply}
            subscribeAppend={s.onAppend}
            noteNames={props.noteNames}
            memoryNames={props.memoryNames}
            slashCommandState={name =>
                slashCommandState(name, s.manifest()?.slashCommands)
            }
        />
    )

    const composerBar = () => (
        <div
            class={column() ? styles.columnComposer : styles.paneComposer}
            data-testid={props.composerTestId}
        >
            {/* Keyed, so a list unfolded in one chat is not unfolded in the next one shown here. */}
            <Show when={props.session} keyed>
                {s => <ChatAgentList agents={s.subagents()} />}
            </Show>
            <ChatComposerBar
                session={props.session}
                placeholder={props.placeholder}
                noteNames={props.noteNames}
                memoryNames={props.memoryNames}
                tagNames={props.tagNames}
                onReady={setComposer}
                below={
                    props.controls === false ? undefined : (
                        <ChatControls
                            session={props.session}
                            chatId={props.chatId}
                        />
                    )
                }
            />
        </div>
    )

    // Keyed on the session itself, so the dialog never outlives the session it was opened on.
    const historyModal = () => (
        <Show when={props.session?.history.open() ? props.session : undefined}>
            {s => (
                <ChatHistoryModal
                    history={s().history}
                    onNewChat={s().startNewChat}
                />
            )}
        </Show>
    )

    const body = () => (
        <Show
            when={column()}
            fallback={
                <Show
                    when={props.session}
                    fallback={
                        <>
                            <div class={styles.pending} />
                            {composerBar()}
                        </>
                    }
                >
                    {s => (
                        <ChatSetupGate session={s()}>
                            {transcript(s())}
                            {composerBar()}
                        </ChatSetupGate>
                    )}
                </Show>
            }
        >
            <>
                <Show when={props.session}>
                    {s => (
                        <ChatSetupGate session={s()} compact>
                            <Show
                                when={
                                    props.empty !== undefined ||
                                    s().transcript.length > 0
                                }
                            >
                                {transcript(s())}
                            </Show>
                        </ChatSetupGate>
                    )}
                </Show>
                {composerBar()}
            </>
        </Show>
    )

    return (
        <>
            {body()}
            {historyModal()}
        </>
    )
}

export default ChatSessionBody
