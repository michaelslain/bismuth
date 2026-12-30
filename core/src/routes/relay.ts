import {
    registerSession,
    endSession,
    startSubagent,
    stopSubagent,
    snapshot as relaySnapshot,
    redactSnapshot,
} from '../relay'
import { markToolWrite } from '../aiLines/chatLines'
import { commandWriter } from '../commandWriter'
import { listWindows, resolveTarget, sendCommand } from '../uiControl'
import { shownItems } from '../server/agentFeeds'
import { isUiControlAllowed } from '../commands'
import { getFileAccess } from '../fileAccess'
import { OPEN_USAGE, resolveOpenTarget } from '../openTarget'
import { readDeniedIn } from '../readDenied'
import { isAbsolute, resolve } from 'node:path'
import { sidecarPairs } from '../files'
import { noteMoved } from '../noteIdentity'
import { isRecord } from '../isRecord'
import { vaultSpellings } from '../daemonRuns/userWrites'
import { ownerOnly } from './ownerOnly'
import { fileOfContent, redactReply, redactWindows, type HiddenContent } from '../uiControlRedact'
import { ok, error, type Handler, type RouteContext } from './context'

/** A window that missed a `path-moved` command still saves its note where the move took it. */
function followMoved(vault: string, args: unknown): void {
    const { from, to } = (args ?? {}) as { from?: unknown; to?: unknown }
    if (typeof from !== 'string' || !from || typeof to !== 'string') return
    for (const p of [{ from, to }, ...sidecarPairs(from, to)]) noteMoved(resolve(vault, p.from), resolve(vault, p.to))
}

export default function relayRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { requestChannel, denyEntriesForRequest, cfg } = ctx

    /** What the request may not see of the app's panes: nothing for the owner, the channel's hidden
     *  files for a chat's shell (uiControlRedact.ts). */
    async function hiddenFor(req: Request): Promise<HiddenContent | undefined> {
        if (requestChannel(req) === 'owner') return undefined
        const denied = await denyEntriesForRequest(req)
        return content => {
            const file = fileOfContent(content)
            return file !== undefined && readDeniedIn(cfg.vault, denied, file)
        }
    }
    return {
        // Relay ingest endpoints — posted to by the relay plugin's hooks (loaded
        // per-session via `claude --plugin-dir <relay>` only inside app terminals). They
        // update the in-process agent registry; they are NOT vault mutations, so they
        // live in the read table (no cache invalidation). All are best-effort: the hooks
        // never block the user, so a 400 here is silently swallowed client-side.
        // `backend` names which agent CLI is reporting (a backend id — "claude", "codex", …). Optional:
        // the original Claude-only hooks don't send it, and the registry defaults it to "claude".
        'POST /relay/session': async req => {
            const { sessionId, terminalId, cwd, backend } =
                (await req.json()) as {
                    sessionId?: string
                    terminalId?: string
                    cwd?: string
                    backend?: string
                }
            if (!sessionId || !terminalId)
                return error('missing sessionId/terminalId', 400)
            registerSession({ sessionId, terminalId, cwd: cwd ?? '', backend })
            return ok({ ok: true })
        },

        'POST /relay/session/end': async req => {
            const { sessionId } = (await req.json()) as { sessionId?: string }
            if (!sessionId) return error('missing sessionId', 400)
            endSession(sessionId)
            return ok({ ok: true })
        },

        'POST /relay/subagent/start': async req => {
            const { parentSessionId, agentId, agentType, workflowId } =
                (await req.json()) as {
                    parentSessionId?: string
                    agentId?: string
                    agentType?: string
                    workflowId?: string
                }
            if (!parentSessionId || !agentId)
                return error('missing parentSessionId/agentId', 400)
            startSubagent({
                parentSessionId,
                agentId,
                agentType: agentType ?? 'agent',
                workflowId: workflowId || undefined,
            })
            return ok({ ok: true })
        },

        'POST /relay/subagent/stop': async req => {
            const { agentId, lastMessage } = (await req.json()) as {
                agentId?: string
                lastMessage?: string
            }
            if (!agentId) return error('missing agentId', 400)
            stopSubagent({ agentId, lastMessage })
            return ok({ ok: true })
        },

        // A file tool of an agent in a terminal tab wrote `path`: the lines it wrote in a note of this vault are marked as
        // ai's. Only the ledger of the marks changes, never the note.
        'POST /relay/tool-write': ownerOnly(ctx, async req => {
            const { path, cwd, response } = (await req.json()) as { path?: unknown; cwd?: unknown; response?: unknown }
            if (typeof path !== 'string' || !path || !isRecord(response)) return error('missing path/response', 400)
            const file = isAbsolute(path) ? path : typeof cwd === 'string' && isAbsolute(cwd) ? resolve(cwd, path) : undefined
            const note = file && vaultSpellings(cfg.vault, file)[0]
            if (note) await markToolWrite(cfg.vault, note, response)
            return ok({ ok: true })
        }),

        // Read side of the registry above, for `bismuth relay list`. A subagent's RelaySubagent can
        // carry `lastMessage` (its SubagentStop last_assistant_message) — free-text output that can
        // quote vault content the same way a chat transcript snippet can — but unlike GET
        // /chat/sessions et al. there IS a non-sensitive projection: everything except lastMessage is
        // bookkeeping (ids, types, timestamps, cwd, backend), so a caller on a lowered (chat or
        // daemon) channel gets that redacted view instead of a blanket 403. See redactSnapshot() in
        // relay.ts for the field-by-field classification.
        'GET /relay/snapshot': async req => {
            const snap = relaySnapshot()
            const channel = requestChannel(req)
            if (channel === 'owner') return ok(snap)
            // a session's folder or name may still name a hidden note
            const redacted = redactSnapshot(snap)
            const denied = await ctx.denyEntriesAfterRead(req)
            return ok({
                sessions: await shownItems(ctx.cfg.vault, channel, denied, redacted.sessions),
                subagents: await shownItems(ctx.cfg.vault, channel, denied, redacted.subagents),
            })
        },

        // App-control read surface (see core/src/uiControl.ts) — the ONLY channel that drives a running
        // window's tabs from outside the webview, powering the `app` CLI group and (through bismuth_cli)
        // MCP app control. Like /relay/* these live in the READ table: /ui/command relays a request to a
        // window and returns its reply; any vault mutation the window then performs runs its OWN
        // invalidation path, so there's nothing for the command route to invalidate.

        // Every connected window (id, distinct label, active tab, tab count). Empty [] when none are open.
        'GET /ui/windows': async req => {
            const windows = listWindows()
            const channel = requestChannel(req)
            if (channel === 'owner') return ok(windows)
            // a tab's id can be the path it shows
            const redacted = redactWindows(windows)
            const tabs = redacted.flatMap(w => (w.activeTabId ? [w.activeTabId] : []))
            const shown = new Set(await shownItems(ctx.cfg.vault, channel, await ctx.denyEntriesAfterRead(req), tabs))
            return ok(redacted.map(w => (w.activeTabId && !shown.has(w.activeTabId) ? { ...w, activeTabId: null } : w)))
        },

        // Relay one command to a window and return its {ok, result|error}. `windowId` picks a specific
        // window; omitted, the single open window is used (0 → 404, many → 409). Two auditable gates run
        // BEFORE dispatch (mirrored client-side in uiControlClient.ts): run-command refuses any
        // blocklisted id (heavyweight verbs + opening chat), and open-tab and split-pane refuse `::chat:` content —
        // opening a live recursive Agent-SDK chat is a deliberately different trust boundary.
        'POST /ui/command': async (req, __) => {
            const { windowId, action, args } = (await req.json()) as {
                windowId?: string
                action?: string
                args?: unknown
            }
            if (typeof action !== 'string' || !action)
                return error('missing action', 400)
            if (action === 'run-command') {
                const id = (args as { id?: unknown } | undefined)?.id
                if (typeof id !== 'string' || !id)
                    return error('run-command requires args.id', 400)
                if (!isUiControlAllowed(id))
                    return error(
                        `command "${id}" is not allowed via app control`,
                        403,
                    )
            }
            const hidden = await hiddenFor(req)
            if (hidden && action === 'path-moved') {
                const { from, to } = (args ?? {}) as { from?: unknown; to?: unknown }
                if ([from, to].some(p => typeof p !== 'string' || hidden(p)))
                    return error('path-moved needs two visible paths', 400)
            }
            let sendArgs = args
            if (action === 'open-tab' || action === 'split-pane') {
                const content = (args as { content?: unknown } | undefined)
                    ?.content
                if (
                    typeof content === 'string' &&
                    content.startsWith('::chat:')
                ) {
                    return error(
                        'opening chat tabs via app control is disabled',
                        403,
                    )
                }
                // A path naming no file is refused here (404) instead of opening a blank tab the
                // caller reads as success; a resolvable one is rewritten vault-relative.
                if (typeof content !== 'string' || !content)
                    return error(`${action} requires args.content`, 400)
                // A page showing one file (export options) opens only for a file the caller sees.
                const shown = content.startsWith('::') ? fileOfContent(content) : undefined
                if (shown !== undefined && hidden?.(shown))
                    return error(`no file "${shown}" in the vault; ${OPEN_USAGE}`, 404)
                const fa = await getFileAccess()
                const resolved = await resolveOpenTarget(
                    cfg.vault,
                    content,
                    // A file hidden from the caller answers as a missing one.
                    async rel =>
                        !hidden?.(rel) && (await fa.statNote(cfg.vault, rel)) != null,
                )
                if (!resolved.ok) return error(resolved.error, 404)
                // `start` runs a program in the tab: only POST /agents/provider/open, owner-only, sends it.
                sendArgs = { ...(args as object), content: resolved.content, start: undefined }
            }
            const target = resolveTarget(windowId)
            if (!target.ok) return error(target.error, target.status)
            const reply = await sendCommand(target.id, action, sendArgs, undefined, commandWriter())
            // the window has saved and repointed its tabs: a file made at the old name from here on is new
            if (action === 'path-moved' && reply.ok) followMoved(cfg.vault, args)
            return ok(hidden ? redactReply(action, reply, hidden) : reply)
        },
    }
}
