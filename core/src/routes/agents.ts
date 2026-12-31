import { sessionHistoryFrames } from '../chatProviders'
import { resolveBackendId } from '../agentBackends/catalog'
import {
    opencodeClient,
    opencodeUnavailableMessage,
    refreshOpencodeFrames,
} from '../chatProviders/opencode/opencode'
import {
    getFreeAgentStatus,
    installedBackendIds,
    startFreeAgentInstall,
} from '../freeAgent'
import type { OpencodeV2Client } from '../chatProviders/opencode/opencodeV2Client'
import { probeLocalServer } from '../agentBackends/contextWindowProbe'
import { serverKindName } from '../agentBackends/contextWindow'
import { normalizeUrl } from '../agentBackends/localModel'
import { setSettingInFile, unsetSettingInFile } from '../settings'
import {
    opencodeServerId,
} from '../chatProviders/opencode/opencodeConfig'
import { savedOpencodeServers } from '../chatProviders/opencode/opencodeLocalServers'
import { providerInfosFromV2 } from '../chatProviders/opencode/opencodeV2Translate'
import {
    listProviders,
    oauthAuthorize,
    oauthCallback,
    OpencodeBadRequest,
    setProviderKey,
} from '../chatProviders/opencode/opencodeProviders'
import { listChatSessionIdsInScope, parseChatScope, type ChatScope } from '../chat'
import { listCodexChats } from '../chatProviders/codex/codexHistory'
import { listOpencodeChats } from '../chatProviders/opencode/opencodeHistory'
import {
    historyOwner,
    listAllChats,
    removeChats,
    removeChatsInScope,
    restoreAllChats,
    searchAllChats,
    warmAllChatSearch,
} from '../chatProviders/chatHistorySources'
import { setChatVisibility } from '../chatLogs'
import {
    chatVisibilityFields,
    isChatVisibility,
    NO_CHAT_RULES,
    readChatVisibility,
    type ChatVisibilityRules,
} from '@bismuth/memory'
import { ok, error, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { ownerWrite } from './ownerWrite'

/** The address two spellings of one server share: `host:port` with `localhost` read as loopback. */
function sameServer(url: string): string {
    try {
        const u = new URL(normalizeUrl(url))
        const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname
        return `${host}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`
    } catch {
        return url
    }
}

function isV2Client(c: unknown): c is OpencodeV2Client {
    return (c as { version?: unknown } | null)?.version === 2
}

/** What a chat visibility change and a chat delete write: the settings file, and the auto notes they
 *  remove from memory. */
const CHAT_VISIBILITY_WRITES = ['.settings', '.daemon/memory']

/** The id of every chat in `scope`, past the newest ones the history list shows. */
async function everyChatId(vault: string, scope: ChatScope): Promise<string[]> {
    const theirs = scope === 'daemon' ? [] : [listCodexChats(vault, 2000), listOpencodeChats(vault, 2000)]
    const lists = await Promise.all([
        listChatSessionIdsInScope(vault, scope).catch(() => []),
        ...theirs.map(list => list.then(rows => rows.map(r => r.sessionId), () => [])),
    ])
    return lists.flat()
}

export default function agentsRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { cfg, requestChannel } = ctx
    const refresh = cfg.refreshOpencodeFrames ?? refreshOpencodeFrames
    /** The vault's chat rules for the history list; an invalid `.settings` shows every chat as
     *  inheriting `all` here, while the deny list (which fails closed) refuses agents. */
    async function chatRules(): Promise<ChatVisibilityRules> {
        const res = await readChatVisibility(cfg.vault)
        return res.ok ? res.rules : NO_CHAT_RULES
    }
    /** The opencode client for a route. A route that asks opencode about the vault's directory
     *  (`vaultDir`) gets the server confined for that vault, since opencode loads that directory's
     *  plugins; a refused vault gets none. The others ride the shared server. */
    const clientFor = (vaultDir?: boolean) =>
        cfg.opencodeClient
            ? cfg.opencodeClient()
            : opencodeClient(vaultDir ? cfg.vault : undefined)
    /** Shared shell of the four /opencode/* provider-connect routes. Owner-only (a connect writes a
     *  credential into the user's opencode store), then the shared opencode server's client — 409
     *  `opencode-missing` when opencode is not installed or its server will not start — then `run`
     *  (opencode 1's SDK client or the opencode 2 client; opencodeProviders.ts drives both).
     *  An OpencodeBadRequest (bad body, or opencode refused it) is a 400 `bad-request` whose message
     *  never carries the key. `connected` re-emits the models/auth frames to every live opencode
     *  session once `run` succeeded. */
    async function opencodeRoute(
        req: Request,
        run: (
            client: NonNullable<Awaited<ReturnType<typeof opencodeClient>>>,
            body: Record<string, unknown>,
        ) => Promise<unknown>,
        opts: { connected?: boolean; body?: boolean; vaultDir?: boolean } = {},
    ): Promise<Response> {
        if (requestChannel(req) !== 'owner')
            return Response.json({ error: 'forbidden' }, { status: 403 })
        const client = await clientFor(opts.vaultDir).catch(() => null)
        if (!client)
            return Response.json(
                {
                    error: 'opencode-missing',
                    message: await opencodeUnavailableMessage(),
                },
                { status: 409 },
            )
        let body: Record<string, unknown> = {}
        if (opts.body) {
            try {
                const parsed = await req.json()
                if (!parsed || typeof parsed !== 'object')
                    throw new Error('not an object')
                body = parsed as Record<string, unknown>
            } catch {
                return Response.json(
                    { error: 'bad-request', message: 'Expected a JSON body.' },
                    { status: 400 },
                )
            }
        }
        try {
            const result = await run(client, body)
            if (opts.connected) void refresh().catch(() => {})
            return Response.json(result)
        } catch (e) {
            if (e instanceof OpencodeBadRequest)
                return Response.json(
                    { error: 'bad-request', message: e.message },
                    { status: 400 },
                )
            throw e
        }
    }

    return {
        // Absolute vault path — the terminal's cwd. The frontend uses it to turn a
        // file dragged from the tree (a vault-relative path) into an absolute path to
        // insert at the shell prompt.
        'GET /terminal/info': async (_, __) => {
            return ok({ vault: cfg.vault })
        },

        // The chat history picker. Both reads operate against the vault (cfg.vault) — the SDK's session
        // store unifies the user's terminal Claude Code sessions AND in-app chat sessions for that cwd.
        //
        // `scope` (user|daemon|all) is the picker's filter, resolved HERE rather than client-side: the
        // scan pages the store until it has `limit` sessions of that scope, which a client filtering a
        // fetched page cannot do (see core/src/chat.ts). Absent/unknown → "user", the default, so an old
        // client or a hand-typed URL gets exactly the pre-filter behavior.
        //
        // Owner-token gate: blanket owner-only, not per-path filtered like /file et al. A past
        // conversation transcript has no single vault path to check visibility against (it may quote
        // the contents of any number of notes, hidden or not, across its whole history), so there's no
        // way to filter it down to "the visible subset" the way a row/search-hit list can be — and
        // there's no legitimate reason for a chat/daemon AGENT (as opposed to the owner's own History
        // picker UI) to read arbitrary past session content over HTTP at all. Refuse outright.
        'GET /chat/sessions': ownerOnly(ctx, async (_, url) => {
            // Every backend's chats (chatHistorySources.ts), each row naming the backend that
            // resumes it.
            const scope = parseChatScope(url.searchParams.get('scope'))
            const quick = url.searchParams.get('quick') === '1'
            // `every=1`: ids alone, of all of them. The CLI's `chat delete --all` for an agent names each
            // chat it may delete, so it needs every one.
            if (url.searchParams.get('every') === '1')
                return ok({ sessions: (await everyChatId(cfg.vault, scope)).map(sessionId => ({ sessionId })) })
            const [sessions, rules] = await Promise.all([
                listAllChats(cfg.vault, scope, undefined, quick),
                chatRules(),
            ])
            // A search of these chats usually comes next. After the list, so reading never delays it.
            void warmAllChatSearch(cfg.vault, scope, quick)
            return ok({
                sessions: sessions.map(s => ({
                    ...s,
                    ...chatVisibilityFields(s.sessionId, rules),
                })),
            })
        }),

        // Replay one past session as ChatFrames (in order) so the client can rehydrate the transcript
        // before binding/resuming it. Empty `id` → empty replay. `provider=opencode` replays from the
        // opencode store (`opencode export`) instead of the Claude Code SDK store.
        //
        // Owner-token gate: blanket owner-only — same reasoning as GET /chat/sessions above (a full
        // transcript replay is exactly the content this route exists to serve, so there's no partial
        // "safe" response to fall back to).
        'GET /chat/session-messages': ownerOnly(ctx, async (_, url) => {
            const id = url.searchParams.get('id')
            // An id replays from the backend that owns it, whichever backend the asking chat runs on.
            const provider = resolveBackendId(
                (id ? historyOwner(id) : null) ??
                    url.searchParams.get('provider') ??
                    undefined,
                (ctx.appConfig.chat as Record<string, unknown> | undefined)
                    ?.provider,
                installedBackendIds,
            )
            return ok({
                frames: id
                    ? await sessionHistoryFrames(id, cfg.vault, provider)
                    : [],
            })
        }),

        // Search past sessions (terminal + in-app) by CONTENT — filters the SDK's own session data
        // (title + message text) and returns matches with a snippet (the SDK has no native session
        // search). Read-only despite POST (the body carries the query), so it lives in routes, not
        // mutatingRoutes — no cache-invalidate / SSE. Empty query → no hits. `scope` mirrors
        // GET /chat/sessions so search always searches the list the picker is showing.
        //
        // Owner-token gate: blanket owner-only, same reasoning as GET /chat/sessions above — this is
        // literally the "one of the enumerated ambient content routes" from the design (a hit's
        // snippet can quote any past turn's text, hidden-note-derived or not, with no path to filter
        // against), not an oversight.
        'POST /chat/search': ownerOnly(ctx, async (req, __) => {
            const { query, scope } = (await req.json()) as {
                query?: string
                scope?: string
            }
            const [hits, rules] = await Promise.all([
                searchAllChats(cfg.vault, query ?? '', parseChatScope(scope)),
                chatRules(),
            ])
            return ok({
                hits: hits.map(h => ({
                    ...h,
                    ...chatVisibilityFields(h.sessionId, rules),
                })),
            })
        }),

        // A past chat's AI visibility (memory/src/chatVisibility.ts): GET reads the chat default;
        // POST sets one chat's own level (`{sessionId, level}`, `level: null` clears it) or the
        // default (`{default: level}`). Owner-only: the rules decide what agents may read, so an agent
        // must never rewrite them, the same reason `folder-visibility` is refused to agents.
        'GET /chat/visibility': ownerOnly(ctx, async () => {
            return ok({ default: (await chatRules()).default })
        }),
        'POST /chat/visibility': ownerOnly(ctx, async req => {
            const body = (await req.json().catch(() => null)) as {
                sessionId?: unknown
                level?: unknown
                default?: unknown
            } | null
            if (!body) return error('expected a JSON body', 400)
            if (body.default !== undefined) {
                if (!isChatVisibility(body.default))
                    return error('invalid visibility', 400)
                const level = body.default
                await ownerWrite(cfg.vault, CHAT_VISIBILITY_WRITES, () =>
                    setChatVisibility(cfg.vault, { default: true }, level, { asAgent: false }),
                )
            } else {
                if (typeof body.sessionId !== 'string' || !body.sessionId)
                    return error('missing sessionId', 400)
                if (body.level !== null && !isChatVisibility(body.level))
                    return error('invalid visibility', 400)
                const sessionId = body.sessionId
                const level = body.level
                await ownerWrite(cfg.vault, CHAT_VISIBILITY_WRITES, () =>
                    setChatVisibility(cfg.vault, { sessionId }, level, { asAgent: false }),
                )
            }
            return ok()
        }),

        // Delete past chats: `{sessionIds}` or every chat in `{scope}`. They wait in the trash for
        // `POST /chat/restore` (the undo) until the purge (core/src/chatLogs.ts). Owner-only.
        'POST /chat/delete': ownerOnly(ctx, async req => {
            const body = (await req.json().catch(() => null)) as {
                sessionIds?: unknown
                scope?: unknown
            } | null
            if (!body) return error('expected a JSON body', 400)
            if (Array.isArray(body.sessionIds)) {
                if (!body.sessionIds.every(id => typeof id === 'string' && id))
                    return error('invalid sessionIds', 400)
                const sessionIds = body.sessionIds as string[]
                const ids = await ownerWrite(cfg.vault, CHAT_VISIBILITY_WRITES, () =>
                    removeChats(cfg.vault, sessionIds),
                )
                return ok({ deleted: ids.length, sessionIds: ids })
            }
            // Strict, unlike the list's lenient parse: an unknown scope must never fall back to
            // deleting the default scope.
            if (
                body.scope !== 'user' &&
                body.scope !== 'daemon' &&
                body.scope !== 'all'
            )
                return error('missing sessionIds or a valid scope', 400)
            const scope = parseChatScope(body.scope)
            const ids = await ownerWrite(cfg.vault, CHAT_VISIBILITY_WRITES, () =>
                removeChatsInScope(cfg.vault, scope),
            )
            return ok({ deleted: ids.length, sessionIds: ids })
        }),

        // Put deleted chats back from the trash: the undo of `POST /chat/delete`. Owner-only.
        'POST /chat/restore': ownerOnly(ctx, async req => {
            const body = (await req.json().catch(() => null)) as {
                sessionIds?: unknown
            } | null
            if (
                !Array.isArray(body?.sessionIds) ||
                !body.sessionIds.every(id => typeof id === 'string' && id)
            )
                return error('missing sessionIds', 400)
            return ok({
                restored: await restoreAllChats(
                    cfg.vault,
                    body.sessionIds as string[],
                ),
            })
        }),

        // opencode provider manager (docs/chat/opencode-providers.md): list what is connected /
        // connectable, store an API key, drive an OAuth sign-in — all over the running `opencode
        // serve`. Owner-only; keys go straight to opencode's own store and are never logged or
        // echoed. Reads + credential writes, no vault change, so they sit in the read table.
        'GET /opencode/providers': req =>
            opencodeRoute(
                req,
                client =>
                    listProviders(client, process.env, { vault: cfg.vault }),
                { vaultDir: true },
            ),
        // Re-sends the models and auth frames to live opencode chats (the manager calls it after
        // `.settings` changes the chat does not see on its own).
        'POST /opencode/refresh': req =>
            opencodeRoute(req, async () => {
                await refresh(cfg.vault)
                return { ok: true }
            }),
        // Local model servers saved in `.settings` (`chat.opencodeServers`), never in opencode's own
        // config. `add` probes the address first; `remove` drops a saved id. The write is left
        // unmarked so the app's settings store reconciles from the watcher.
        'POST /opencode/local-servers': req =>
            opencodeRoute(
                req,
                async (client, b) => {
                    const saved = await savedOpencodeServers(cfg.vault)
                    const write = async (
                        next: typeof saved,
                    ): Promise<void> => {
                        // Sparse settings: an empty list is the default, so the key goes.
                        if (next.length)
                            await setSettingInFile(
                                cfg.vault,
                                ['chat', 'opencodeServers'],
                                next,
                                { asAgent: false, keepsAddresses: true },
                            )
                        else
                            await unsetSettingInFile(
                                cfg.vault,
                                ['chat', 'opencodeServers'],
                                { asAgent: false, keepsAddresses: true },
                            )
                        // Detached: the refresh waits for any running opencode turn, and the
                        // answer below must not.
                        void refresh(cfg.vault).catch(() => {})
                    }
                    const list = async () => {
                        const opts = { vault: cfg.vault }
                        try {
                            return await listProviders(client, process.env, opts)
                        } catch {
                            // The detached refresh replaced the shared server mid-list: list once
                            // more through the live one.
                            const live = await clientFor(true).catch(
                                () => null,
                            )
                            if (!live)
                                throw new OpencodeBadRequest(
                                    'opencode could not list providers',
                                )
                            return listProviders(live, process.env, opts)
                        }
                    }
                    if (typeof b.remove === 'string') {
                        await write(saved.filter(s => s.id !== b.remove))
                        return await list()
                    }
                    const add = b.add as
                        | { url?: unknown; apiKey?: unknown }
                        | undefined
                    const raw =
                        typeof add?.url === 'string' ? add.url.trim() : ''
                    if (!raw)
                        throw new OpencodeBadRequest('A server address is required.')
                    const url = normalizeUrl(
                        /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
                            ? raw
                            : `http://${raw}`,
                    )
                    if (!/^https?:\/\/[^\s/]+/.test(url))
                        throw new OpencodeBadRequest('That is not a server address.')
                    const apiKey =
                        typeof add?.apiKey === 'string' ? add.apiKey.trim() : ''
                    const probe = await probeLocalServer(url, apiKey)
                    if (!probe) return { outcome: 'nothing', url }
                    const key = sameServer(probe.url)
                    const reached = isV2Client(client)
                        ? providerInfosFromV2(
                              await client
                                  .providers(cfg.vault)
                                  .catch(() => [] as unknown[]),
                          ).filter(p => p.baseURL)
                        : []
                    const hit =
                        saved.find(s => sameServer(s.url) === key) ??
                        reached.find(p => sameServer(p.baseURL ?? '') === key)
                    if (hit) return { outcome: 'existing', name: hit.name }
                    const name = serverKindName(probe.kind)
                    const id = opencodeServerId(name, [
                        ...saved.map(s => s.id),
                        ...reached.map(p => p.id),
                    ])
                    await write([...saved, { id, name, url: probe.url, apiKey }])
                    const next = await list()
                    return {
                        outcome: 'saved',
                        server: next.local?.find(l => l.id === id) ?? {
                            id,
                            name,
                            url: new URL(probe.url).host,
                            models: probe.models.filter(m => !m.embedding)
                                .length,
                            source: 'saved',
                        },
                        list: next,
                    }
                },
                { body: true, vaultDir: true },
            ),
        'POST /opencode/auth': req =>
            opencodeRoute(
                req,
                async (client, b) => {
                    await setProviderKey(
                        client,
                        b.id as string,
                        b.key as string,
                    )
                    return { ok: true }
                },
                { connected: true, body: true },
            ),
        'POST /opencode/oauth/authorize': req =>
            opencodeRoute(
                req,
                (client, b) =>
                    oauthAuthorize(client, b.id as string, b.method as number),
                { body: true },
            ),
        'POST /opencode/oauth/callback': req =>
            opencodeRoute(
                req,
                async (client, b) => {
                    await oauthCallback(
                        client,
                        b.id as string,
                        b.method as number,
                        typeof b.code === 'string' ? b.code : undefined,
                    )
                    return { ok: true }
                },
                { connected: true, body: true },
            ),

        // Free agent (docs/api/http-reference.md): status of the managed opencode download + a
        // one-click install. Owner-only — it downloads and installs an executable.
        'GET /agents/free': ownerOnly(ctx, () => {
            return ok(getFreeAgentStatus())
        }),
        'POST /agents/free/install': ownerOnly(ctx, () => {
            return ok(startFreeAgentInstall())
        }),
    }
}
