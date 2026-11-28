// app/src/chat/chatNames.ts
// Per-chat NAME set with `/rename`, keyed by the chat id (the ::chat:<uuid> content id's suffix) and
// persisted in localStorage, so the name belongs to the chat rather than to whichever tab holds it:
// it follows the chat into a split, onto another tab, through a Cmd+Shift+T reopen and a reload.
// Same shape as chatColors.ts. Signal-backed so the tab label and the chat header rename live.
import { createSignal } from 'solid-js'
import { createChatKeyedStore } from './chatKeyedStore'

const KEY = 'bismuth-chat-names-v1'
const CAP = 200

/** One chat id → the name the user gave it. */
export interface ChatNameEntry {
    chatId: string
    name: string
}

function isNameEntry(x: unknown): x is ChatNameEntry {
    return (
        !!x &&
        typeof x === 'object' &&
        typeof (x as ChatNameEntry).chatId === 'string' &&
        typeof (x as ChatNameEntry).name === 'string'
    )
}

const store = createChatKeyedStore<ChatNameEntry>(KEY, CAP, isNameEntry)

// A reactive mirror of the persisted store, seeded once from storage on module load.
const [names, setNames] = createSignal<ChatNameEntry[]>(store.read())

/** The name a chat was given, or undefined. REACTIVE. */
export function chatName(chatId: string): string | undefined {
    return store.lookup(names(), chatId)?.name
}

/** Name a chat; a blank name clears it (back to the conversation title). Persists. */
export function setChatName(chatId: string, name: string): void {
    if (!chatId) return
    const n = name.trim()
    const next = n
        ? store.upsert(names(), chatId, { chatId, name: n })
        : store.remove(names(), chatId)
    setNames(next)
    store.write(next)
}
