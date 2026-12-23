// core/src/chatProviders/titleFromPrompt.ts
// Shared "synthesize a chat tab title from the user's first prompt" helpers, used by the opencode,
// Codex and ACP drivers: Claude gets a real conversation-summary title off the SDK, but those
// backends carry no session-title field on the wire, so the title is derived from the first message.
import { stripEditorContext } from '../chat'
import { emit, type SessionSink } from './sessionSink'

/** Session tab title from the user's first prompt: `<editor-context>` preamble stripped, whitespace
 *  collapsed, truncated with an ellipsis. */
export function titleFromPrompt(text: string, max = 48): string {
    const clean = stripEditorContext(text).replace(/\s+/g, ' ').trim()
    if (!clean) return ''
    return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`
}

/** Name the tab off a turn's prompt: once per session, at the first prompt that yields a title. */
export function emitPromptTitle(
    s: SessionSink & { titleSent?: boolean; resumed?: boolean },
    text: string,
): void {
    if (s.titleSent) return
    const title = titleFromPrompt(text)
    if (!title) return
    s.titleSent = true
    emit(s, { type: 'title', title, ...(s.resumed ? { resumed: true } : {}) })
}
