// Pure decisions for a chat socket that reconnects: what a `history` frame turns into, and what to
// do when the server says the session it was bound to is gone. No framework imports.
import type { ChatFrame } from '../../../core/src/chat/frames'
import {
    buildTranscript,
    stripEditorContext,
    type TurnItem,
    type UserItem,
} from './chatTranscriptLogic'

export const PRIVATE_SESSION_GONE_LINE =
    'This private chat ended while the app was disconnected, and was erased.'

/** The transcript after a `history` frame: the frames rebuild it, except that an empty history
 *  (a backend with no disk history, answering a resume) never wipes a transcript already held. */
export function transcriptAfterHistory(
    current: readonly TurnItem[],
    frames: readonly ChatFrame[],
): TurnItem[] {
    if (frames.length === 0 && current.length > 0) return current as TurnItem[]
    return buildTranscript(frames)
}

/** A message as this client sent it, `text` as typed. */
export type SentMessage = {
    id: string
    text: string
}

/** The same message in a bubble, a send and a history, where no id tells them apart: the words
 *  without the editor-context preamble. Images do not count, as some histories keep none. */
function messageKey(m: { text: string }): string {
    return stripEditorContext(m.text).trim()
}

/** Of the messages sent and never confirmed, those `frames` does not hold. One whose id is in the
 *  history is held. The others go by their words: `before` is the transcript the history replaces,
 *  and it counts the copies of a message the server already held, so one said twice is not taken for
 *  held. The words alone would send a message again when a compacted history dropped its older copy. */
export function lostMessages<T extends SentMessage>(
    sent: readonly T[],
    before: readonly TurnItem[],
    frames: readonly ChatFrame[],
): T[] {
    const heldIds = new Set<string>()
    const held = new Map<string, number>()
    const count = (key: string, by: number) =>
        held.set(key, (held.get(key) ?? 0) + by)
    for (const frame of frames)
        if (frame.type === 'user-message') {
            count(messageKey(frame), 1)
            if (frame.id) heldIds.add(frame.id)
        }
    for (const item of before)
        if (item.role === 'user' && !item.queueId) count(messageKey(item), -1)
    // A held message takes its own copy, so it never stands in for another that says the same.
    for (const m of sent) count(messageKey(m), heldIds.has(m.id) ? 0 : 1)
    return sent.filter(m => {
        if (heldIds.has(m.id)) return false
        const key = messageKey(m)
        if ((held.get(key) ?? 0) <= 0) return true
        count(key, -1)
        return false
    })
}

/** Take each sent message's bubble off the transcript: the one carrying its id, else the last one
 *  saying the same. */
export function dropBubbles(
    transcript: TurnItem[],
    sent: readonly SentMessage[],
): void {
    for (const m of sent) {
        const users = transcript.filter(
            (i): i is UserItem => i.role === 'user',
        )
        const bubble =
            users.find(i => i.queueId === m.id || i.deliveryId === m.id) ??
            users
                .filter(i => !i.queueId && messageKey(i) === messageKey(m))
                .pop()
        if (bubble) transcript.splice(transcript.indexOf(bubble), 1)
    }
}

export type SessionGoneAction =
    | { kind: 'resume'; sessionId: string }
    | { kind: 'open' }
    | { kind: 'error'; message: string }

/** What to do on `session-gone`: a remembered public conversation resumes silently; none yet opens
 *  a fresh session; a private one was erased with its session, and says so. */
export function sessionGoneAction(state: {
    lastSessionId: string | null
    isPrivate: boolean
}): SessionGoneAction {
    if (state.isPrivate)
        return { kind: 'error', message: PRIVATE_SESSION_GONE_LINE }
    if (state.lastSessionId)
        return { kind: 'resume', sessionId: state.lastSessionId }
    return { kind: 'open' }
}

/** The id worth resuming: a session named before any turn has nothing on disk, so resuming it
 *  fails with "No conversation found"; it opens fresh instead. */
export function resumableSessionId(
    lastSessionId: string | null,
    hasTurn: boolean,
): string | null {
    return hasTurn ? lastSessionId : null
}

/** The session a plain reconnect re-requests: its `history` replaces the transcript, so frames a
 *  half-open socket swallowed during a sleep are not lost. A private chat or one with no turn has
 *  nothing to replay. */
export function reconnectResumeId(state: {
    hasTurn: boolean
    lastSessionId: string | null
    isPrivate: boolean
}): string | null {
    if (state.isPrivate) return null
    return resumableSessionId(state.lastSessionId, state.hasTurn)
}
