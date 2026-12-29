import { randomUUID } from 'node:crypto'
import type { SDKMessage, SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatFrame } from './frames'
import { STOP_NOTICE } from '../chatSoftStop'

/** Coerce a tool_result `content` (string | block array | other) into a sensible display string. */
export function stringifyToolContent(content: unknown): string {
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
        const parts: string[] = []
        for (const block of content) {
            if (block && typeof block === 'object') {
                const b = block as Record<string, unknown>
                if (b.type === 'text' && typeof b.text === 'string') {
                    parts.push(b.text)
                    continue
                }
            }
            // Non-text block (image, etc.) — render its JSON so nothing is silently dropped.
            try {
                parts.push(JSON.stringify(block))
            } catch {
                parts.push(String(block))
            }
        }
        return parts.join('\n')
    }
    if (content == null) return ''
    try {
        return JSON.stringify(content)
    } catch {
        return String(content)
    }
}

/** The visual chat prepends a `<editor-context>…</editor-context>` preamble (active file / open
 *  tabs / selection) to the WIRE message only — it's grounding context for Claude, never user prose.
 *  The live bubble is pushed raw client-side, but on HISTORY RESUME the bubble is reconstructed from
 *  the SDK-persisted content, which still carries the preamble — so strip a leading preamble block
 *  here so a replayed bubble shows only what the user actually typed. Kept in sync with
 *  ChatView.buildEditorContext (a lone `<editor-context>` line … `</editor-context>` then a blank line). */
export function stripEditorContext(text: string): string {
    return text.replace(
        /^<editor-context>\n[\s\S]*?\n<\/editor-context>\n\n/,
        '',
    )
}

/**
 * Pure: the model a session was LAST set to, recovered from the CLI's OWN transcript records.
 * Query.setModel() (and the TUI's /model command) writes a user message of the fixed shape
 * `<command-name>/model</command-name> … <command-args>X</command-args>` into the session file
 * (verified live against CLI 2.1.x) — the same record the CLI itself restores the model from on
 * resume. Scans BACKWARD for the newest record; returns its (trimmed) args, or null when the
 * session never had a /model record (or the newest one is empty). Fallback for resumed sessions
 * that predate chatModelStore.ts (Bug #89), so even old conversations report their own model in
 * the spawn-time synthetic manifest.
 */
export function sessionModelFromMessages(
    messages: readonly { type?: string; message?: unknown }[],
): string | null {
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i]
        if (!msg || msg.type !== 'user') continue
        const content =
            msg.message && typeof msg.message === 'object'
                ? (msg.message as { content?: unknown }).content
                : undefined
        if (typeof content !== 'string') continue // /model records are plain-string user messages
        if (!content.includes('<command-name>/model</command-name>')) continue
        const args = content
            .match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]
            ?.trim()
        return args || null // the NEWEST record decides — an empty one means "no usable info"
    }
    return null
}

/** A slash command as the CLI stores it in the session file (`<command-message>slido</command-message>
 *  <command-name>/slido</command-name>`, an optional `<command-args>…</command-args>`, in either
 *  order and indentation) turned back into what the person typed: `/slido` or `/reading <args>`.
 *  Any other text is returned unchanged. */
export function commandRecordText(text: string): string {
    if (!/^\s*<command-(?:message|name)>/.test(text)) return text
    const name = text.match(/<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/)?.[1]
    if (!name) return text
    const rest = text.replace(
        /\s*<command-(message|name|args)>[\s\S]*?<\/command-\1>/g,
        '',
    )
    if (rest.trim()) return text
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim()
    return args ? `/${name} ${args}` : `/${name}`
}

/** Coerce a user message's `content` (string | block array) into its plain prose. Used when
 *  replaying history: pulls the `text` out of `{role:"user", content}` (the raw Anthropic shape),
 *  joining the text blocks and ignoring tool_result/non-text blocks (those become tool-result frames). */
export function userMessageText(content: unknown): string {
    let text = ''
    if (typeof content === 'string') {
        text = content
    } else if (Array.isArray(content)) {
        const parts: string[] = []
        for (const block of content) {
            if (block && typeof block === 'object') {
                const b = block as Record<string, unknown>
                if (b.type === 'text' && typeof b.text === 'string')
                    parts.push(b.text)
            }
        }
        text = parts.join('')
    }
    return commandRecordText(stripEditorContext(text))
}

/**
 * The single SOURCE-OF-TRUTH translator: one SDK message → the ChatFrame(s) it produces. Shared by
 * the live drain loop AND history replay so both render identically.
 *
 * `live` distinguishes the two consumers:
 *  - live=true (drain loop): assistant text/thinking already streamed via `stream_event` deltas, so
 *    an `assistant` message contributes only its `tool_use` blocks (no double-emit). User turns are
 *    the client's own input (never echoed back), so a `user` message contributes only tool_result
 *    frames. `system`/`result` are handled inline by the drain loop (they touch session state) and
 *    are NOT translated here.
 *  - live=false (history): there are no deltas, so an `assistant` message contributes its text +
 *    thinking + tool_use blocks in order, a `user` message contributes a `user-message` frame for
 *    its prose AND tool-result frames for any tool_result blocks. `system` carries no replayable UI.
 */
export function translateSdkMessage(
    msg: SessionMessage | SDKMessage,
    opts: { live: boolean },
): ChatFrame[] {
    const frames: ChatFrame[] = []

    if (msg.type === 'assistant') {
        const content = (msg.message as { content?: unknown }).content
        if (Array.isArray(content)) {
            for (const block of content) {
                if (!block || typeof block !== 'object') continue
                const b = block as Record<string, unknown>
                if (b.type === 'tool_use') {
                    frames.push({
                        type: 'tool-use',
                        id: typeof b.id === 'string' ? b.id : randomUUID(),
                        name: typeof b.name === 'string' ? b.name : 'tool',
                        input: b.input,
                    })
                } else if (!opts.live) {
                    // History has no deltas — replay assistant prose + thinking from the final blocks.
                    if (
                        b.type === 'text' &&
                        typeof b.text === 'string' &&
                        b.text.length
                    ) {
                        frames.push({
                            type: 'assistant-text',
                            text: b.text,
                            start: true,
                        })
                    } else if (
                        b.type === 'thinking' &&
                        typeof b.thinking === 'string' &&
                        b.thinking.length
                    ) {
                        frames.push({ type: 'thinking', text: b.thinking })
                    }
                }
            }
        }
        return frames
    }

    if (msg.type === 'user') {
        const content = (msg.message as { content?: unknown }).content
        // A live user message is ONLY the carrier of tool_result blocks (the user's own prompt came from
        // the client). In history we also surface the prose — and any persisted image attachments —
        // as a user-message bubble; an image-only turn (no text blocks) must not vanish from replay.
        if (!opts.live) {
            const text = userMessageText(content)
            // A subagent's report-back is the app's own input, never the user's words: it opens
            // its own reply instead of a bubble.
            if (text.trimStart().startsWith('<task-notification>')) {
                return [
                    { type: 'result', isError: false, numTurns: 1, costUsd: null },
                ]
            }
            const images: string[] = []
            if (Array.isArray(content)) {
                for (const block of content) {
                    if (!block || typeof block !== 'object') continue
                    const b = block as Record<string, unknown>
                    if (b.type !== 'image') continue
                    const src = b.source as
                        | { type?: string; media_type?: string; data?: string }
                        | undefined
                    if (
                        src &&
                        src.type === 'base64' &&
                        typeof src.media_type === 'string' &&
                        typeof src.data === 'string'
                    ) {
                        images.push(`data:${src.media_type};base64,${src.data}`)
                    }
                }
            }
            // Pure tool_result carrier messages have neither — keep skipping those (no empty bubbles).
            // STOP_NOTICE is the app's own message to the model, never the user's words.
            if ((text.length && text !== STOP_NOTICE) || images.length)
                frames.push({
                    type: 'user-message',
                    text,
                    ...(images.length ? { images } : {}),
                    ...(typeof msg.uuid === 'string' ? { id: msg.uuid } : {}),
                })
        }
        if (Array.isArray(content)) {
            for (const block of content) {
                if (!block || typeof block !== 'object') continue
                const b = block as Record<string, unknown>
                if (b.type === 'tool_result') {
                    frames.push({
                        type: 'tool-result',
                        id:
                            typeof b.tool_use_id === 'string'
                                ? b.tool_use_id
                                : '',
                        content: stringifyToolContent(b.content),
                        isError: b.is_error === true,
                    })
                }
            }
        }
        return frames
    }

    // system / result carry no frame here — the live loop handles them inline (they mutate session
    // state); history has nothing replayable from them.
    return frames
}

/**
 * The frame a live `stream_event` carries, or null. A text or thinking delta becomes an
 * `assistant-text` or `thinking` frame. A text block's `content_block_start` sets `block.starting`,
 * and that block's first delta carries `start: true` and clears it. Without the mark two text blocks
 * with nothing visible between them (an empty thinking block streams no delta) join into one
 * markdown string, and a block ending in a code fence swallows the text after it.
 */
export function streamEventFrame(
    event: unknown,
    block: { starting: boolean },
): ChatFrame | null {
    const ev = event as {
        type?: string
        content_block?: { type?: string }
        delta?: { type?: string; text?: string; thinking?: string }
    } | null
    if (
        ev?.type === 'content_block_start' &&
        ev.content_block?.type === 'text'
    ) {
        block.starting = true
        return null
    }
    if (ev?.type !== 'content_block_delta' || !ev.delta) return null
    const d = ev.delta
    if (
        d.type === 'text_delta' &&
        typeof d.text === 'string' &&
        d.text.length
    ) {
        const start = block.starting
        block.starting = false
        return start
            ? { type: 'assistant-text', text: d.text, start: true }
            : { type: 'assistant-text', text: d.text }
    }
    if (
        d.type === 'thinking_delta' &&
        typeof d.thinking === 'string' &&
        d.thinking.length
    )
        return { type: 'thinking', text: d.thinking }
    return null
}

/**
 * The assistant text/thinking frames that must be emitted DIRECTLY from a final `assistant` message
 * because they never arrived as `stream_event` deltas (BUG #19). A normal streamed reply produces
 * deltas first (streamedTextLen/streamedThinkingLen > 0), so the live drain loop skips its final
 * blocks to avoid double-emitting. But a locally-executed built-in slash command (/context, /help,
 * /cost, …) delivers its whole output as one assistant text block with NO deltas — so when nothing
 * streamed for a given block kind, that kind's blocks are returned here and emitted verbatim. Pure
 * (no session/side-effects) so the de-dupe rule is unit-tested independent of a live `claude`.
 */
export function unstreamedAssistantFrames(
    msg: { message?: { content?: unknown } },
    streamedTextLen: number,
    streamedThinkingLen: number,
): ChatFrame[] {
    const frames: ChatFrame[] = []
    if (streamedTextLen > 0 && streamedThinkingLen > 0) return frames // everything already streamed
    const content = msg.message?.content
    if (!Array.isArray(content)) return frames
    for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (
            streamedTextLen === 0 &&
            b.type === 'text' &&
            typeof b.text === 'string' &&
            b.text.length
        ) {
            frames.push({
                type: 'assistant-text',
                text: b.text,
                start: true,
            })
        } else if (
            streamedThinkingLen === 0 &&
            b.type === 'thinking' &&
            typeof b.thinking === 'string' &&
            b.thinking.length
        ) {
            frames.push({ type: 'thinking', text: b.thinking })
        }
    }
    return frames
}

/**
 * BUG #39: matches ONLY the bare "/mcp" command (optional surrounding whitespace, case-insensitive,
 * no arguments) — the one built-in slash command this chat intercepts locally instead of forwarding
 * to the CLI subprocess. Verified against a live session: run programmatically (this app never runs
 * the interactive TUI), the SDK's OWN "/mcp" stubs out to a synthetic assistant reply "'/mcp' isn't
 * available in this environment." — it's a TUI-only interactive picker with no headless output, so
 * forwarding the text is never useful. Every OTHER slash command (recognized or not) is left to the
 * SDK, which already answers visibly on its own: an unrecognized command comes back as a synthetic
 * "Unknown command: /x", and every other TUI-only command gets the same "isn't available" stub — so
 * this is the only stub actually worth replacing with real data (see docs/chat/overview.md).
 */
export function isMcpCommand(text: string): boolean {
    return /^\/mcp\s*$/i.test(text.trim())
}

/**
 * BUG #39: the composer's slash autocomplete is driven VERBATIM from the init manifest's
 * `slash_commands`, which the SDK deliberately limits to headless-usable commands — it OMITS
 * TUI-only ones like "/mcp". But this chat answers "/mcp" LOCALLY (isMcpCommand/answerMcpCommand),
 * so it IS a usable command here — it just never appeared in the popover. Splice the locally-handled
 * command names into the manifest's list so the autocomplete lists them. Deduped (a future SDK that
 * DOES surface "/mcp" won't double it) and order-stable (SDK commands first, synthetics appended) so
 * the popover ordering stays deterministic. Pure → unit-tested in core/test/chat.test.ts.
 */
export const LOCAL_SLASH_COMMANDS = ['mcp'] as const

/** The description + argument hint of each command, keyed by name, from the SDK's full command list
 *  (`initializationResult().commands`, `commands_changed`). The per-turn `init` message carries names
 *  only, so the chat session keeps these and attaches them to every manifest it sends. Empty strings
 *  are dropped, so a command with neither shows its bare name; a repeated name keeps its first
 *  entry; HTML entities are decoded. Pure. */
export interface CommandMeta {
    names: string[]
    details: Record<string, string>
    hints: Record<string, string>
}
// The SDK sends a skill's description HTML-escaped (`&lt;attach file&gt;`); the popover prints text.
export const ENTITIES: Record<string, string> = {
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&amp;': '&',
}
export const unescapeEntities = (text: string) =>
    text.replace(/&(?:lt|gt|quot|#39|amp);/g, e => ENTITIES[e])

export function commandMetaFrom(
    commands: { name: string; description?: string; argumentHint?: string }[],
): CommandMeta {
    const meta: CommandMeta = { names: [], details: {}, hints: {} }
    for (const c of commands) {
        // A name listed twice (a user skill shadowing a built-in of the same name) keeps the first
        // entry, the one listed from the more specific scope.
        if (!c?.name || meta.names.includes(c.name)) continue
        meta.names.push(c.name)
        const detail = unescapeEntities(c.description ?? '').trim()
        const hint = unescapeEntities(c.argumentHint ?? '').trim()
        if (detail) meta.details[c.name] = detail
        // "/mcp" is answered here (isMcpCommand) and none of the CLI's arguments for it work headless.
        if (hint && c.name !== 'mcp') meta.hints[c.name] = hint
    }
    return meta
}
export function withLocalSlashCommands(commands: string[]): string[] {
    const out = [...commands]
    for (const c of LOCAL_SLASH_COMMANDS) if (!out.includes(c)) out.push(c)
    return out
}

/** The minimal per-server shape formatMcpStatus needs — a projection of the SDK's McpServerStatus
 *  (name/status/tools[]) down to a tool COUNT, so the pure formatter needs no SDK types at all. */
export interface ChatMcpServerSummary {
    name: string
    status: string
    toolCount?: number
}

/**
 * Pure: render the "/mcp" reply body from a snapshot of MCP server statuses — the same data
 * Query.mcpServerStatus() returns (also what powers the header's connected/total count), just
 * projected to name + status + tool count. Mirrors the Claude Code CLI's own /mcp panel (which
 * server, is it connected, how many tools) as a plain markdown list rendered like any assistant
 * reply, rather than the SDK's non-interactive stub. No servers configured is reported plainly
 * instead of an empty list.
 */
export function formatMcpStatus(servers: ChatMcpServerSummary[]): string {
    if (!servers.length)
        return 'No MCP servers are configured for this session.'
    const lines = servers.map(s => {
        const tools =
            typeof s.toolCount === 'number'
                ? ` — ${s.toolCount} tool${s.toolCount === 1 ? '' : 's'}`
                : ''
        return `- **${s.name}** — ${s.status}${tools}`
    })
    return `**MCP Servers** (${servers.length})\n\n${lines.join('\n')}`
}
