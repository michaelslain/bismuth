// app/src/feedback/feedbackKickoff.ts
// The interview's opening turn: owed from the start gesture until the session can take it, then sent
// once. Held here, not in FeedbackPageHost, so a page remounted before the chat connects still sends
// it, and one remounted afterwards does not send it again.
import { createSignal } from 'solid-js'
import type { ChatSession } from '../chat/chatSession'
import { INTERVIEW_KICKOFF } from './feedbackLogic'

export const RETRY_MS = 1000

const [owed, setOwed] = createSignal<string | null>(null)

/** Owe chat `chatId` its opening turn. */
export const armFeedbackKickoff = (chatId: string): void => void setOwed(chatId)

export type KickoffTarget = Pick<
    ChatSession,
    'manifest' | 'streaming' | 'setupError' | 'gateRefusal' | 'sendText'
>

/** Send the owed opening turn if `s` is connected and idle; otherwise it stays owed, through a setup
 *  error or refusal too. Reads its conditions reactively: call from an effect. */
export function sendFeedbackKickoff(chatId: string | null, s: KickoffTarget | undefined): void {
    // manifest lands only after the socket opened and the backend spawned (chatSession.ts onopen)
    if (!chatId || owed() !== chatId || !s) return
    if (!s.manifest() || s.streaming() || s.setupError() || s.gateRefusal()) return
    setOwed(null)
    const send = async () => {
        if (await s.sendText(INTERVIEW_KICKOFF)) return
        // The connection dropped before the send landed. Owed again after a wait: the manifest outlives
        // the socket, so at once would only send into the closed one over and over.
        setTimeout(() => owed() === null && setOwed(chatId), RETRY_MS)
    }
    // A microtask later: the session's first-manifest handler sets the permission mode, effort and
    // model right after publishing the manifest, and those must reach the backend before this turn.
    queueMicrotask(() => void send())
}
