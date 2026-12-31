// core/src/chat/chatToolWrites.ts: a chat's tool calls, as the app's own writes. While a daemon run
// records, a file a chat writes must not be claimed as the run's change, or undoing the run would put
// the chat's edit back. Each chat tool call that can write is noted as a user write from its
// `tool-use` frame until its `tool-result`, the turn's `done` or `error`, or the session's close
// (core/src/daemonRuns/userWrites.ts). A file tool names its file; any other tool that can write (a
// shell, an MCP tool) names none, so anything. A note never outlives MAX_NOTE_MS. The same span says which
// lines the chat wrote (core/src/aiLines/chatLines.ts).
import { resolve } from 'node:path'
import { watchChatWrites } from '../aiLines/chatLines'
import type { ChatFrame } from '../chat'
import { beginLongUserWrite, vaultSpellings } from '../daemonRuns/userWrites'

/** Tools that only read, lowercased: the Claude SDK's names, opencode's, codex's and ACP's `kind`s. */
const READ_ONLY = new Set([
    'read',
    'grep',
    'glob',
    'ls',
    'list',
    'webfetch',
    'web_search',
    'websearch',
    'todowrite',
    'askuserquestion',
    'exitplanmode',
    'bashoutput',
    'toolsearch',
    'search',
    'fetch',
    'think',
])

/** The longest a chat tool call stays noted: a call whose end never arrives stops covering runs. */
const MAX_NOTE_MS = 15 * 60_000

const open = new WeakMap<object, Map<string, (isOk?: boolean) => void>>()

/** The vault-relative file a tool call names: '' when it names none, null when it is outside the vault. */
function fileOf(vault: string, input: unknown): string | null {
    if (typeof input !== 'object' || input === null) return ''
    const rec = input as Record<string, unknown>
    const p = rec.file_path ?? rec.filePath ?? rec.notebook_path ?? rec.path
    if (typeof p !== 'string' || p === '') return ''
    return vaultSpellings(vault, resolve(vault, p))[0] ?? null
}

export function isReadOnlyTool(frame: Extract<ChatFrame, { type: 'tool-use' }>): boolean {
    return READ_ONLY.has(frame.name.toLowerCase()) || (frame.kind !== undefined && READ_ONLY.has(frame.kind.toLowerCase()))
}

/** End every chat tool call `session` still has noted: the session closed or its turn stopped. */
export function endChatToolWrites(session: object): void {
    const calls = open.get(session)
    if (!calls) return
    for (const end of calls.values()) end()
    calls.clear()
}

/** Note or end the user write a chat frame opens or closes. `vault` is the session's folder. */
export function noteChatToolWrite(session: object, vault: string | undefined, frame: ChatFrame): void {
    if (!vault) return
    if (frame.type === 'tool-use') {
        if (isReadOnlyTool(frame)) return
        const file = fileOf(vault, frame.input)
        if (file === null) return
        let calls = open.get(session)
        if (!calls) open.set(session, (calls = new Map()))
        calls.get(frame.id)?.()
        const end = beginLongUserWrite(vault, file === '' ? [] : [file])
        const mark = watchChatWrites(vault, file, frame.input)
        const cap = setTimeout(end, MAX_NOTE_MS)
        cap.unref?.()
        calls.set(frame.id, (isOk = false) => {
            clearTimeout(cap)
            end()
            void mark(isOk)
        })
    } else if (frame.type === 'tool-result') {
        const calls = open.get(session)
        calls?.get(frame.id)?.(!frame.isError)
        calls?.delete(frame.id)
    } else if (frame.type === 'done' || frame.type === 'error') {
        endChatToolWrites(session)
    }
}
