// Pure decisions for a chat socket that reconnects: what a `history` frame turns into, and what to
// do when the server says the session it was bound to is gone. No framework imports.
import type { ChatFrame } from '../../../core/src/chat/frames'
import { applyChatFrame, type TurnItem } from './chatTranscriptLogic'

export const PRIVATE_SESSION_GONE_LINE =
    'This private chat ended while the app was disconnected, and was erased.'

/** The transcript a `history` frame's frames build: each goes through applyChatFrame, the same
 *  applier live frames use, so a replay and a live stream agree. */
export function transcriptFromHistory(frames: readonly ChatFrame[]): TurnItem[] {
    const transcript: TurnItem[] = []
    for (const frame of frames) applyChatFrame(transcript, frame)
    return transcript
}

/** The transcript after a `history` frame: the frames rebuild it, except that an empty history
 *  (a backend with no disk history, answering a resume) never wipes a transcript already held. */
export function transcriptAfterHistory(
    current: readonly TurnItem[],
    frames: readonly ChatFrame[],
): TurnItem[] {
    if (frames.length === 0 && current.length > 0) return current as TurnItem[]
    return transcriptFromHistory(frames)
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
