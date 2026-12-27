// app/src/chat/chatList.ts
// The chat history list as it was last read, one per scope, shared by every chat in the window: the
// history dialog opens on it at once and refreshes behind it. In memory only.
import { api, type ChatScope, type ChatSessionInfo } from '../api'

const held = new Map<ChatScope, ChatSessionInfo[]>()

/** The rows last read for `scope`, or undefined when there are none to show yet. */
export const heldChats = (scope: ChatScope): ChatSessionInfo[] | undefined =>
    held.get(scope)

/** Goes up with every read and every edit. A read's rows are kept only while it is the newest read of
 *  its scope and nothing was edited since it was asked, so a late answer never brings a chat back. */
let clock = 0
const newest = new Map<ChatScope, number>()

/** Ask for `scope`'s rows and keep them for the next time the dialog opens. */
async function read(scope: ChatScope, quick: boolean): Promise<ChatSessionInfo[]> {
    const asked = ++clock
    newest.set(scope, asked)
    try {
        const rows = await api.chatSessions(scope, quick)
        if (newest.get(scope) === asked) {
            if (rows.length) held.set(scope, rows)
            else held.delete(scope)
        }
        return rows
    } catch (e) {
        // A failed read counts as none, so the next chat that opens may prime the list again.
        if (newest.get(scope) === asked) newest.delete(scope)
        throw e
    }
}

/** A chat was deleted, restored or had its visibility changed: no held list is right any more. */
export function forgetHeldChats(): void {
    held.clear()
    newest.clear()
}

/** Read the list for `scope`. With nothing held, a backend whose own server must start first would
 *  keep every row waiting, so `onQuick` gets the rows that come straight from files meanwhile. */
export async function fetchChats(
    scope: ChatScope,
    onQuick?: (rows: ChatSessionInfo[]) => void,
): Promise<ChatSessionInfo[]> {
    let done = false
    const full = read(scope, false)
    if (onQuick && !held.has(scope))
        api.chatSessions(scope, true).then(
            rows => {
                if (!done && rows.length) onQuick(rows)
            },
            () => {},
        )
    try {
        return await full
    } finally {
        done = true
    }
}

/** Read the default list ahead of the first time the dialog opens. Starts no backend's server. */
export function primeChats(): void {
    if (newest.has('user')) return
    read('user', true).catch(() => {})
}

/** Whether two lists would draw the same rows, so a refresh that changed nothing redraws nothing. */
export const sameChats = (
    a: readonly ChatSessionInfo[],
    b: readonly ChatSessionInfo[],
): boolean => a.length === b.length && JSON.stringify(a) === JSON.stringify(b)
