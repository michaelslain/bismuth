// core/src/chatProviders/outsideAsk.ts
// The card a chat shows when its agent's `bismuth` command would write through a link that leads out of the vault, or
// change a background process (core/src/outsideWrite.ts). It is a `permission` frame that Bismuth sends itself, whatever the agent and whatever
// permission mode the chat is in: the agent program never hears of it, and the command waits for the answer.
import { randomUUID } from 'node:crypto'
import { fullAutoOf } from '../fullAuto'
import { isProcessChange, landingsOf, type Asked } from '../outsideWrite'
import { commandText, outsideShown, processAsk } from '../outsideWritePage'
import { allowEachAlways, allowOnce, canAllowAlways, commandPrint, takeOnce, type Command } from '../outsideWriteStore'
import { emit, settlePrompt, type SessionSink } from './sessionSink'

/** `waiting`: no answer yet, and the card stays. */
export type OutsideAnswer = 'allow' | 'deny' | 'waiting'

type Pending = {
    chatId: string
    /** The places and the command: the same ones asked again wait on the same card. */
    key: string
    asked: Asked
    command: Command
    waiters: Set<(answer: OutsideAnswer) => void>
}

const pending = new Map<string, Pending>()

/** Less than an agent's own tool call may take, so the command ends by itself with what to say. */
const WAIT_MS = 90_000

/** Shows the card in the chat, and settles with the person's answer. `gone` tells that the command no longer waits. */
export function askInChat(
    { chatId, session }: { chatId: string; session: SessionSink },
    asked: Asked,
    command: Command,
    name: string,
    { waitMs = WAIT_MS, gone, input }: { waitMs?: number; gone?: AbortSignal; input?: Record<string, unknown> } = {},
): Promise<OutsideAnswer> {
    if (gone?.aborted) return Promise.resolve('waiting')
    const key = JSON.stringify([landingsOf(asked), command])
    let id = [...pending].find(([, p]) => p.chatId === chatId && p.key === key)?.[0]
    if (id === undefined) {
        id = `outside-${randomUUID()}`
        pending.set(id, { chatId, key, asked, command, waiters: new Set() })
    }
    // again when the chat has lost the card, and when no command waits on it any more: the card moves down to this one
    if (!session.prompts?.has(id) || pending.get(id)!.waiters.size === 0)
        emit(session, {
            type: 'permission',
            id,
            toolName: name,
            // a write of a file tool is no `bismuth` command, and shows what it is
            input: input ?? { command: commandText(command) },
            ...(isProcessChange(asked) ? { process: processAsk(asked) } : { outside: outsideShown(asked.writes) }),
            ...(fullAutoOf(asked.vault) === 'unconfirmed' && { isUnconfirmed: true }),
        })
    const { waiters } = pending.get(id)!
    return new Promise(done => {
        const settle = (answer: OutsideAnswer) => {
            clearTimeout(timer)
            waiters.delete(settle)
            done(answer)
        }
        const timer = setTimeout(() => settle('waiting'), waitMs)
        waiters.add(settle)
        // the command was stopped: a yes is kept for its next run
        gone?.addEventListener('abort', () => settle('waiting'), { once: true })
    })
}

/** The person's answer to a card. False when `id` is not one of these, but the agent's own. A yes that comes after the
 *  command gave up is kept for the next time that same command runs. */
export function answerOutside(chatId: string, session: SessionSink | undefined, id: string, behavior: 'allow' | 'deny', always = false): boolean {
    const ask = pending.get(id)
    if (!ask || ask.chatId !== chatId) return id.startsWith('outside-')
    pending.delete(id)
    if (session) settlePrompt(session, id)
    if (behavior === 'allow') {
        const { asked } = ask
        if (always && !isProcessChange(asked) && asked.writes.every(w => canAllowAlways(w.place))) allowEachAlways(asked.vault, asked.writes)
        else if (ask.waiters.size === 0) allowOnce(asked.vault, commandPrint(ask.command), landingsOf(asked))
    } else takeOnce(ask.asked.vault, commandPrint(ask.command))
    for (const settle of [...ask.waiters]) settle(behavior)
    return true
}

/** The turn was stopped or the chat closed: what waited is not allowed. */
export function dropOutside(chatId: string, session?: SessionSink): void {
    for (const [id, ask] of [...pending]) {
        if (ask.chatId !== chatId) continue
        pending.delete(id)
        if (session) settlePrompt(session, id)
        for (const settle of [...ask.waiters]) settle('deny')
    }
}
