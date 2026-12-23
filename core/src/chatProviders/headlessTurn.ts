// core/src/chatProviders/headlessTurn.ts
// One non-interactive turn on any chat backend: open a throwaway chat, send the text, collect the
// assistant prose, close the chat. Used by features that need a single model answer (page
// transcription) without a UI sink. Tests inject a fake ChatBackend through `deps`.
import { randomUUID } from 'node:crypto'
import { CHAT_BACKENDS, type ChatBackend } from './backends'
import { holdTurn, type TurnHold } from '../agentBackends/confinement'
import { setTurnVault } from '../agentBackends/localModelProbe'
import type { BackendId } from '../agentBackends/catalog'
import type { ChatFrame, ChatImage } from '../chat'

export type HeadlessTurn = {
    backend: BackendId
    model?: string
    cwd: string
    text: string
    images?: ChatImage[]
    timeoutMs?: number
    /** Aborting ends the turn at once, closes and erases its chat like a finished turn, and rejects. */
    signal?: AbortSignal
    /** Set when the turn runs for an agent: it is then kept from the files this vault hides from that
     *  agent, whatever its text asks for. `cwd` must be a folder made for this turn. */
    hold?: TurnHold
    /** The vault the text comes from, when `cwd` is a folder made for this turn: the turn then runs on
     *  that vault's `localModel`. */
    vault?: string
}

const DEFAULT_TIMEOUT_MS = 180_000

/** Codes of the errors this module makes itself, so a caller can say them in its own words; a backend's
 *  own error carries none of these. */
export const TURN_TIMED_OUT = 'TURN_TIMED_OUT'
export const TURN_ASKED = 'TURN_ASKED'
export const TURN_FAILED = 'TURN_FAILED'

const coded = (message: string, code: string) => Object.assign(new Error(message), { code })

export function runHeadlessTurn(
    turn: HeadlessTurn,
    deps: { backends?: Record<BackendId, ChatBackend> } = {},
): Promise<string> {
    const backend = (deps.backends ?? CHAT_BACKENDS)[turn.backend]
    const chatId = `headless-${randomUUID()}`
    const timeoutMs = turn.timeoutMs ?? DEFAULT_TIMEOUT_MS
    if (turn.hold) holdTurn(turn.cwd, turn.hold)
    if (turn.vault) setTurnVault(turn.cwd, turn.vault)

    return new Promise<string>((resolve, reject) => {
        if (turn.signal?.aborted) {
            reject(new Error(`${turn.backend} turn was stopped`))
            return
        }
        let text = ''
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined

        const finish = (err?: Error) => {
            if (settled) return
            settled = true
            if (timer) clearTimeout(timer)
            turn.signal?.removeEventListener('abort', onAbort)
            try {
                // erase the session (page image + text) from the backend's own store
                backend.setPrivate(chatId, true)
            } catch {
                // best effort
            }
            try {
                backend.closeChat(chatId)
            } catch {
                // closing is best effort; the outcome is already decided
            }
            if (err) reject(err)
            else resolve(text)
        }

        const onAbort = () => finish(new Error(`${turn.backend} turn was stopped`))
        turn.signal?.addEventListener('abort', onAbort, { once: true })

        const sink = (frame: ChatFrame) => {
            if (settled) return
            if (frame.type === 'assistant-text') text += frame.text
            else if (frame.type === 'error') {
                finish(frame.message ? new Error(frame.message) : coded(`${turn.backend} failed (${frame.code})`, TURN_FAILED))
            } else if (frame.type === 'result') {
                if (frame.isError) {
                    finish(text.trim() ? new Error(text.trim()) : coded(`${turn.backend} turn failed`, TURN_FAILED))
                } else finish()
            } else if (frame.type === 'done') finish()
            else if (frame.type === 'permission' || frame.type === 'question') {
                finish(
                    coded(
                        `${turn.backend} asked for ${frame.type === 'permission' ? frame.toolName : 'input'}; transcription allows no tools`,
                        TURN_ASKED,
                    ),
                )
            }
        }

        timer = setTimeout(
            () => finish(coded(`${turn.backend} turn timed out after ${timeoutMs} ms`, TURN_TIMED_OUT)),
            timeoutMs,
        )

        try {
            const ctx = { chatId, cwd: turn.cwd, sink }
            // A driver keeps a model only for a chat it has, so open it first
            if (turn.model) {
                backend.openSession(ctx)
                backend.setModel(chatId, turn.model)
            }
            backend.sendMessage({
                ...ctx,
                text: turn.text,
                ...(turn.images?.length ? { images: turn.images } : {}),
            })
        } catch (e) {
            finish(e instanceof Error ? e : new Error(String(e)))
        }
    })
}
