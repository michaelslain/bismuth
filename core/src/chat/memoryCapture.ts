import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk'
import {
    buildAutoNoteBody,
    extractText,
    isChatVisibleTo,
    readChatVisibility,
    resolveChatVisibility,
    writeAutoNote,
    type TranscriptEntry,
} from '@bismuth/memory'
import { beginUserWrite } from '../daemonRuns/userWrites'
import { buildDenyPaths, isDeniedPath } from '../visibility'
import { readSettings } from '../settings'
import type { ChatSession } from './registry'

/** Pull file paths referenced in a message's `<editor-context>` preamble (Active file / Open
 *  tabs / selection source — see app/src/chatEditorContext.ts, the exact format this mirrors) so
 *  captureToMemory can check whether any of them the daemon isn't allowed to see was part of the
 *  conversation. Best-effort text scan of that one fixed format, not a general parser. */
export function extractEditorContextPaths(text: string): string[] {
    const block = text.match(
        /<editor-context>([\s\S]*?)<\/editor-context>/,
    )?.[1]
    if (!block) return []
    const out: string[] = []
    const active = block.match(/^Active file: (.+)$/m)
    if (active) out.push(active[1]!.trim())
    const tabs = block.match(/^Open tabs: (.+)$/m)
    if (tabs)
        out.push(
            ...tabs[1]!
                .split(',')
                .map(s => s.trim())
                .filter(Boolean),
        )
    const refs = block.match(/^Referenced files: (.+)$/m)
    if (refs)
        out.push(
            ...refs[1]!
                .split(',')
                .map(s => s.trim())
                .filter(Boolean),
        )
    // `Active pane:` names a path only in the export-screen form; every other label is ignored.
    // Must match the producer: EXPORT_PANE_LABEL in app/src/chat/paneContextLabel.ts
    const pane = block.match(/^Active pane: export options for (.+)$/m)
    if (pane) out.push(pane[1]!.trim())
    const sel = block.match(/^Current selection \(from (.+)\):$/m)
    if (sel) out.push(sel[1]!.trim())
    return out
}

/**
 * Capture a finished chat's conversation into the vault's 3rd brain as an auto note — the
 * in-app twin of the relay SessionEnd hook, sharing the same pure transcript pipeline
 * (@bismuth/memory), so the dream cron consolidates visual chats too. Fire-and-forget,
 * latched by `captured`, gated on the daemon being enabled (memoryDir set) and the session
 * having done real work (>=1 completed turn) and on `daemon.saveSessions` being true in the vault's
 * `.settings` (absent = off). Never blocks or fails teardown.
 *
 * Chat-visibility gate: skips the capture when the chat's own `chatVisibility` level, else the
 * `default`, hides it from the daemon (`chat-only` or `hidden`), or when `chatVisibility` is unreadable.
 *
 * Visibility gate: skips the WHOLE capture if any file referenced in the session's own
 * <editor-context> preambles is restricted from the daemon (isVisibleToDaemon false — i.e.
 * "chat-only" OR "hidden"). Hidden files never reach this preamble in the first place
 * (ChatView.tsx's buildEditorContext already drops them), but a "chat-only" file is legitimately
 * visible to chat and would otherwise land in a memory note the daemon later recalls — this is
 * the load-bearing enforcement point for that tier, not a fast-follow. Coarse (whole-session, not
 * per-turn) by design: simpler and fails toward NOT capturing rather than partially leaking.
 */
export function captureToMemory(
    s: Pick<
        ChatSession,
        'memoryDir' | 'sessionId' | 'turnCount' | 'captured' | 'cwd' | 'private'
    >,
    getMessages: typeof getSessionMessages = getSessionMessages,
): Promise<void> {
    if (s.private) return Promise.resolve() // a private conversation is never written to memory
    if (!s.memoryDir || !s.sessionId || s.turnCount < 1 || s.captured)
        return Promise.resolve()
    s.captured = true
    const sessionId = s.sessionId
    const { cwd, memoryDir } = s
    return (async () => {
        try {
            // `daemon.saveSessions` is read at this moment, so a toggle applies to the next chat end.
            const saveSessions = (await readSettings(cwd))?.data?.daemon as
                { saveSessions?: unknown } | undefined
            if (saveSessions?.saveSessions !== true) return
            // A chat hidden from the daemon (its own level or the chat default) is never captured.
            const chats = await readChatVisibility(cwd)
            if (
                !chats.ok ||
                !isChatVisibleTo(
                    resolveChatVisibility(sessionId, chats.rules),
                    'daemon',
                )
            )
                return
            const messages = await getMessages(sessionId, { dir: cwd })
            const entries = messages as TranscriptEntry[]
            // denyPathSet carries BOTH the vault-relative form (matches editor-context paths + a
            // relative tool file_path) AND the canonical-absolute form (matches the SDK's own absolute
            // path reporting), so a check against either form is safe.
            const restrictedEntries = await buildDenyPaths(cwd, 'daemon')
            // isDeniedPath rather than an exact-match Set: case-folds and matches subpaths, so a
            // differently-cased path can't smuggle a restricted file's content into daemon memory.
            const restricted = {
                has: (p: string) => isDeniedPath(restrictedEntries, p),
            }
            // Both path forms, for the Bash-command substring scan below.
            const restrictedForms = restrictedEntries
                .flatMap(e => [e.rel, e.abs])
                .filter(Boolean)
            const touchedRestricted = entries.some(e => {
                // (1) Any daemon-restricted file NAMED in the fixed <editor-context> preamble.
                const text = extractText(e.message)
                if (
                    text &&
                    extractEditorContextPaths(text).some(p => restricted.has(p))
                )
                    return true
                // (2) Any daemon-restricted file the model actually OPENED via a tool call — a chat-only
                // file discussed by name (not in a tab) is legitimately readable by chat, but its content
                // must never land in a daemon-recalled memory note. Scan assistant tool_use blocks for
                // the file-path-shaped inputs, plus Bash command strings that mention a restricted path
                // (a chat-only file has no chat-side sandbox deny, so a `cat` of it is possible). Cast
                // past TranscriptEntry's narrow message type to reach the raw content blocks.
                const content = (e.message as { content?: unknown } | undefined)
                    ?.content
                if (!Array.isArray(content)) return false
                return content.some(block => {
                    if (!block || typeof block !== 'object') return false
                    const b = block as Record<string, unknown>
                    if (b.type !== 'tool_use') return false
                    const input = (b.input ?? {}) as Record<string, unknown>
                    for (const key of ['file_path', 'notebook_path', 'path']) {
                        const v = input[key]
                        if (typeof v === 'string' && restricted.has(v))
                            return true
                    }
                    const cmd = input.command // Bash: best-effort substring match on the restricted paths
                    if (typeof cmd === 'string') {
                        const lower = cmd.toLowerCase()
                        for (const p of restrictedForms)
                            if (lower.includes(p.toLowerCase())) return true
                    }
                    return false
                })
            })
            if (touchedRestricted) return // a chat-only/hidden file was discussed or opened — never capture
            const body = buildAutoNoteBody(entries)
            if (body === null) return // trivial
            // Not the work of a daemon run that happens to be recording: noted, so it is not put back.
            const endWrite = beginUserWrite(cwd, ['.daemon/memory'])
            try {
                await writeAutoNote(memoryDir, sessionId, 'chat', body)
            } finally {
                endWrite?.()
            }
        } catch {
            /* best-effort — memory capture must never surface as a chat error */
        }
    })()
}
