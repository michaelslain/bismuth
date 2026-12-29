// app/src/chatTranscript.ts
//
// The PURE frame → transcript reducer for the visual chat (ChatView.tsx). The backend translates the
// Agent SDK's message stream into `ChatFrame`s (core/src/chat.ts is the single source of truth for
// that wire contract) and pushes them down the /chat WebSocket; this module folds those frames into
// the ordered `TurnItem[]` the transcript renders from.
//
// Split out of ChatView.tsx (a ~2,700-line component) for the same reason as its ~13 sibling
// chat*.ts modules: the frames are PLAIN DATA, so the whole transcript-building rule set — when a
// new assistant turn starts, when a streamed delta merges into the trailing part vs. opens a new
// one, how a late `tool-result` finds its chip — is expressible without a WebSocket, a signal, or a
// DOM. Keeping it here makes it unit-testable (chatTranscript.test.ts) and lets a static
// `ChatFrame[]` drive the transcript in Storybook, neither of which was reachable while the logic
// lived inline in a component fed only by a live Agent-SDK session.
//
// SCOPE — this module owns the TRANSCRIPT only. Eight frame kinds build it (see applyChatFrame);
// the other eight drive session/header state that is irreducibly effectful and stays in ChatView:
// `manifest` (pushes set_permission_mode/set_effort/set_model back DOWN the socket and writes
// localStorage), `models`/`auth`/`context` (header signals), `title`/`session` (cross-module
// publishers — chatTitles.ts, chatSessionStore.ts, chatOrigin.ts), `done` (streaming flag + the
// queued-turn dispatcher), and `error` (the setup / visibility-refusal / per-turn error signals).
// Those are not transcript state and are deliberately NOT pretended to be pure here.
//
// MUTATES IN PLACE. `applyChatFrame` takes the transcript array and edits it, which is exactly the
// shape Solid's `produce` draft wants (ChatView calls it inside `setTranscript(produce(...))`), and
// what a fold in `buildTranscript` wants too. It is otherwise pure: no I/O, no globals, no clock.

import type { ChatFrame, ChatQuestion } from '../../../core/src/chat'
import type { OutsideShown, ProcessAsk } from '../../../core/src/chat/frames'

// ── Transcript model ──────────────────────────────────────────────────────────────────────
// The transcript is an ordered list of turn ITEMS. A `user` item is one sent message. An
// `assistant` item is a whole assistant turn — a list of ordered PARTS (prose / thinking / a
// tool call / an inline permission prompt) interleaved in arrival order, plus an optional
// result footer. Streaming deltas append into the current assistant turn's trailing part.

/** A run of streamed assistant prose (markdown), accumulated across `assistant-text` deltas. */
export interface TextPart {
    kind: 'text'
    text: string
}
/** A run of streamed extended-thinking text, accumulated across `thinking` deltas. */
export interface ThinkingPart {
    kind: 'thinking'
    text: string
}
/** A tool invocation chip; `result`/`isError` fill in when the matching tool-result arrives.
 *  `toolKind` (NOT `kind` — that name is already the part discriminant) is the frame's optional
 *  machine token for the call, used only to pick the icon; see chatToolIcon.ts. */
export interface ToolPart {
    kind: 'tool'
    id: string
    name: string
    toolKind?: string
    input: unknown
    result: string | null
    isError: boolean
    pending: boolean
}
/** An inline permission prompt; `answered` records the user's choice once they pick. `cancelled`
 *  marks a prompt orphaned by Stop (the backend denied it when the turn aborted) — rendered as a
 *  muted "Cancelled" note, NOT as a user denial, and its buttons stop being actionable. */
export interface PermissionPart {
    kind: 'permission'
    id: string
    toolName: string
    input: unknown
    /** The command asks to write outside the vault, to these places. */
    outside?: OutsideShown
    /** What the agent's command would change of a background process. */
    process?: ProcessAsk
    /** The setting that stops these questions is on, but not by the person's hand. */
    isUnconfirmed?: true
    answered: null | { behavior: 'allow' | 'deny'; always: boolean }
    cancelled?: boolean
}
/** An interactive AskUserQuestion prompt: 1-4 multiple-choice questions rendered as option buttons.
 *  `answered` records the submitted answers (question text → chosen answer string) once the user picks;
 *  `cancelled` marks a prompt skipped or orphaned by Stop (rendered as a muted "Skipped", buttons
 *  inert). Only one of answered/cancelled is ever set. */
export interface QuestionPart {
    kind: 'question'
    id: string
    questions: ChatQuestion[]
    answered: null | Record<string, string>
    cancelled?: boolean
}
export type AssistantPart =
    TextPart | ThinkingPart | ToolPart | PermissionPart | QuestionPart

export interface UserItem {
    role: 'user'
    text: string
    images?: string[] // data: URLs, shown in the bubble
    /** Staged while a turn streams (dimmed bubble + cancel); cleared when actually dispatched. */
    queued?: boolean
    /** Joins the bubble to its entry in the queued-turns list for cancel-before-send. */
    queueId?: string
    /** Already sent to a backend that reads messages mid-turn, which has not taken it up yet. Shown
     *  as queued with no cancel: it cannot be called back. A `delivered` frame clears it. */
    deliveryId?: string
    /** Epoch ms this client put the turn on screen as it was sent; absent on a turn read back from
     *  history. A fresh turn's leading skill plays its sent ripple once. */
    sentAt?: number
}
export interface AssistantItem {
    role: 'assistant'
    parts: AssistantPart[]
    /** Set from the turn's `result` frame — a muted footer (turns + cost). */
    footer: { numTurns: number; costUsd: number | null } | null
    /** The person stopped this reply; its footer line leads with `stopped`. Output the backend had
     *  already sent still lands here, so the mark always closes the reply. */
    stopped?: boolean
}
/** A transient, non-error system notice (BUG #87) — confirms a client-side slash command actually
 *  DID something (e.g. `/chrome` toggling a setting with no other visible surface nearby), without
 *  claiming to be part of the conversation (no "You"/persona label, not sent to the model, not
 *  replayed from session history). Rendered as a quiet one-line notice, like .chat-turn-error but
 *  neutral instead of danger-colored. NEVER produced by a frame — ChatView pushes these directly
 *  from its client-side slash commands — but it is part of the item union the transcript renders. */
export interface SystemItem {
    role: 'system'
    text: string
}
export type TurnItem = UserItem | AssistantItem | SystemItem

// ── Reducer internals ─────────────────────────────────────────────────────────────────────

/** Ensure the trailing item is an assistant turn (creating one if the transcript is empty or ends
 *  with a user/system item), then hand it to `fn`. */
function withAssistant(
    transcript: TurnItem[],
    fn: (a: AssistantItem) => void,
    /** A reply whose footer is set is closed: output after it opens a new reply, so a turn the
     *  backend starts on its own (a subagent's report-back) never lands in the one that ended.
     *  The `result` frame itself passes false: it only sets the footer. */
    openNew = true,
): void {
    // A message still waiting to be read sits below the reply that is running, so that reply's
    // output keeps landing above it: everything under a sent message answers it.
    const at = waitingTail(transcript)
    let last: TurnItem | undefined = transcript[at - 1]
    if (
        !last ||
        last.role !== 'assistant' ||
        (openNew && last.footer)
    ) {
        const a: AssistantItem = { role: 'assistant', parts: [], footer: null }
        transcript.splice(at, 0, a)
        last = a
    }
    fn(last as AssistantItem)
}

/** Where the trailing run of user turns still waiting to be read starts (`length` when there is
 *  none): a staged turn, or one sent mid-reply that the backend has not taken up. */
export function waitingTail(transcript: readonly TurnItem[]): number {
    let i = transcript.length
    while (i > 0) {
        const it = transcript[i - 1]
        if (it.role !== 'user' || !it.queued) break
        i--
    }
    return i
}

/** The reply that was running was stopped: it is marked (opening an empty one when nothing had come
 *  back yet) and its footer reads `stopped`, above any message still waiting. */
export function markStopped(transcript: TurnItem[]): void {
    withAssistant(transcript, a => (a.stopped = true), false)
}

/** Append a prose/thinking delta into the assistant turn's trailing part of that kind, or start a
 *  new part (so an interleaved tool call splits prose into separate bubbles). */
function appendStream(
    transcript: TurnItem[],
    kind: 'text' | 'thinking',
    text: string,
    /** The first delta of a new block: never joined onto the part before, so a text block that
     *  ends in a code fence still closes it. */
    start = false,
): void {
    withAssistant(transcript, a => {
        const tail = a.parts[a.parts.length - 1]
        if (!start && tail && tail.kind === kind) tail.text += text
        // `{ kind, text }` widens `kind` to "text"|"thinking", which isn't assignable to the
        // discriminated AssistantPart union — the cast (sound: it IS a TextPart|ThinkingPart) keeps it
        // a one-liner without the narrowing ternary.
        else a.parts.push({ kind, text } as TextPart | ThinkingPart)
    })
}

/** A tool call's result has arrived. */
function settleCall(
    part: ToolPart,
    frame: Extract<ChatFrame, { type: 'tool-result' }>,
): void {
    part.result = frame.content
    part.isError = frame.isError
    part.pending = false
}

// ── The reducer ───────────────────────────────────────────────────────────────────────────

/**
 * Apply ONE frame's transcript effect to `transcript`, IN PLACE.
 *
 * Returns whether this frame is a TRANSCRIPT frame — i.e. whether the caller should treat the
 * transcript as touched (ChatView scrolls to the bottom exactly when this is true). It is
 * deliberately a property of the frame KIND, not of whether anything actually changed: a
 * `tool-result` whose chip isn't in the transcript still counts, matching the pre-extraction
 * behaviour where `scrollToBottom()` ran unconditionally after the id lookup.
 *
 * The switch is EXHAUSTIVE over `ChatFrame` (the `never` assignment in `default` is a compile-time
 * guard): a newly-added frame variant fails typecheck here rather than being silently dropped from
 * the transcript, which is the failure mode this seam exists to prevent.
 */
export function applyChatFrame(
    transcript: TurnItem[],
    frame: ChatFrame,
): boolean {
    switch (frame.type) {
        case 'user-message':
            // A replayed past user turn (history only — live user messages come from ChatView's send(),
            // not the wire). Rendered as a user bubble, identical to a freshly-sent one — including any
            // persisted image attachments (data: URLs), so an image-only turn doesn't vanish.
            transcript.push({
                role: 'user',
                // The live log keeps the preamble the message went out with.
                text: stripEditorContext(frame.text),
                images: frame.images,
            })
            return true

        case 'assistant-text':
            appendStream(transcript, 'text', frame.text, frame.start === true)
            return true

        case 'thinking':
            appendStream(transcript, 'thinking', frame.text)
            return true

        case 'tool-use':
            withAssistant(transcript, a => {
                a.parts.push({
                    kind: 'tool',
                    id: frame.id,
                    name: frame.name,
                    toolKind: frame.kind,
                    input: frame.input,
                    result: null,
                    isError: false,
                    pending: true,
                })
            })
            return true

        case 'tool-result':
            // Match the chip by id anywhere in the transcript (results can arrive out of band) — the
            // FIRST match in transcript order wins, and a result for an unknown id is simply dropped.
            for (const item of transcript) {
                if (item.role !== 'assistant') continue
                const part = item.parts.find(
                    p => p.kind === 'tool' && p.id === frame.id,
                ) as ToolPart | undefined
                if (part) {
                    settleCall(part, frame)
                    break
                }
            }
            return true

        case 'permission':
            // a card that is asked again moves here: two with one id would leave one that answers nothing
            for (const item of transcript)
                if (item.role === 'assistant')
                    item.parts = item.parts.filter(p => p.kind !== 'permission' || p.id !== frame.id || p.answered)
            withAssistant(transcript, a => {
                a.parts.push({
                    kind: 'permission',
                    id: frame.id,
                    toolName: frame.toolName,
                    input: frame.input,
                    ...(frame.outside ? { outside: frame.outside } : {}),
                    ...(frame.process ? { process: frame.process } : {}),
                    ...(frame.isUnconfirmed ? { isUnconfirmed: true } : {}),
                    answered: null,
                })
            })
            return true

        case 'question':
            // AskUserQuestion: rendered as an interactive card (QuestionCard). Parking the dialog
            // server-side keeps the turn from ending, so no extra client-side gating is needed — a
            // follow-up message the user sends meanwhile is STAGED (ChatView's streaming() is still true)
            // and dispatched on `done`, which only fires once the question is answered or skipped.
            withAssistant(transcript, a => {
                a.parts.push({
                    kind: 'question',
                    id: frame.id,
                    questions: frame.questions,
                    answered: null,
                })
            })
            return true

        case 'delivered': {
            // The backend took these up now: each moves below what the running reply has said so far
            // (above any message still waiting), so the output that follows reads as its answer.
            const taken: UserItem[] = []
            for (let i = transcript.length - 1; i >= 0; i--) {
                const item = transcript[i]
                if (
                    item.role === 'user' &&
                    item.deliveryId &&
                    frame.ids.includes(item.deliveryId)
                ) {
                    transcript.splice(i, 1)
                    taken.unshift({
                        ...item,
                        queued: false,
                        deliveryId: undefined,
                    })
                }
            }
            transcript.splice(waitingTail(transcript), 0, ...taken)
            return taken.length > 0
        }

        case 'result':
            // The turn's muted footer (turns + cost). The `isError` flag ALSO raises ChatView's inline
            // turn-error notice, which is signal state, not transcript state — handled by the caller.
            withAssistant(
                transcript,
                a => {
                    a.footer = {
                        numTurns: frame.numTurns,
                        costUsd: frame.costUsd,
                    }
                },
                false,
            )
            return true

        // ── Frames with NO transcript effect ────────────────────────────────────────────────────
        // Listed explicitly (never a bare `default`) so the exhaustiveness guard below stays live.
        // Each drives session/header state ChatView owns — see the SCOPE note in this file's header.
        case 'manifest': // → header model / permission mode / effort, and set_* pushes back down the socket
        case 'mcp-status': // → header mcp warning
        case 'done': // → streaming flag + queued-turn dispatch
        case 'models': // → header model picker
        case 'auth': // → header auth pill (opencode credentials)
        case 'agents': // → the chat's agent word
        case 'model-refused': // → header model revert
        case 'title': // → publishChatTitle (names the TAB, not a transcript item)
        case 'session': // → rememberChatSession / publishChatOrigin
        case 'context': // → header context-usage pill
        case 'subagent': // → ChatSession.subagents (the strip above the composer), never a transcript item
        case 'background': // → ChatSession.backgroundWork, never a transcript item
        case 'error': // → setup / visibility-refusal / per-turn error signals
        case 'retry': // → ChatSession.retryNote (the muted line under the working row)
        case 'history': // → ChatSession rebuilds the whole transcript from its frames
        case 'received': // → ChatSession gives back what the server never took
            return false

        default: {
            // Compile-time exhaustiveness: if `ChatFrame` gains a variant, this assignment fails to
            // typecheck — the variant must be handled (or explicitly listed as transcript-neutral above).
            const exhaustive: never = frame
            void exhaustive
            return false
        }
    }
}

/** `text` without the editor-context preamble a message is sent with. Core's disk history strips it
 *  (core/src/chat/translate.ts, which the app cannot import), its live log does not. */
export function stripEditorContext(text: string): string {
    return text.replace(
        /^<editor-context>\n[\s\S]*?\n<\/editor-context>\n\n/,
        '',
    )
}

/**
 * Fold a whole frame stream into a fresh transcript — the same result the live socket would have
 * produced by applying each frame in arrival order. This is what makes a STATIC `ChatFrame[]` able
 * to drive the transcript UI (Storybook, tests) with no WebSocket and no Agent-SDK session.
 */
export function buildTranscript(frames: readonly ChatFrame[]): TurnItem[] {
    const transcript: TurnItem[] = []
    // Each call by id, so a result finds its chip without a walk over the whole transcript (a long
    // conversation holds thousands of both). The first call of an id wins, as in applyChatFrame.
    const calls = new Map<string, ToolPart>()
    for (const frame of frames) {
        if (frame.type === 'tool-result') {
            const call = calls.get(frame.id)
            if (call) settleCall(call, frame)
            continue
        }
        applyChatFrame(transcript, frame)
        if (frame.type === 'tool-use' && !calls.has(frame.id)) {
            const turn = transcript[waitingTail(transcript) - 1] as AssistantItem
            calls.set(frame.id, turn.parts[turn.parts.length - 1] as ToolPart)
        }
    }
    return transcript
}
