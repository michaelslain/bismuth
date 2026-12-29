// app/src/chat/chatAsk.ts
// A question an agent waits on in a chat, for the pop-up over the app (ChatAskHost).
import type { ChatFrame, ProcessAsk } from '../../../core/src/chat/frames'

export type ChatAsk = {
    id: string
    change: ProcessAsk
    /** The whole command that a yes lets run. */
    command: string
    isUnconfirmed?: boolean
}

/** One of them, with the chat it is of. */
export type ChatAskOf = { chatId: string; ask: ChatAsk }

/** The command in the input of a `bismuth` command's question. */
export const commandOf = (input: unknown): string => String((input as { command?: unknown } | null)?.command ?? '')

/** The question a frame asks, if it is one on a background process. */
export function askOf(frame: ChatFrame): ChatAsk | undefined {
    if (frame.type !== 'permission' || !frame.process) return undefined
    const { id, input, process: change, isUnconfirmed } = frame
    return { id, change, command: commandOf(input), isUnconfirmed }
}

/** Which one to show: `shown` for as long as it waits, so that none takes its place under the pointer. */
export function nextAsk(all: readonly ChatAskOf[], shown?: ChatAskOf): ChatAskOf | undefined {
    return all.find(a => a.ask === shown?.ask) ?? all[0]
}

/** For this long after a pop-up opens, or after a key is typed in it, a press answers nothing: it was meant for what was
 *  there before. */
export const SETTLE_MS = 500
