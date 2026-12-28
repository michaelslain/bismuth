// core/src/chatProviders/opencodeServer.ts
// Lifecycle for the persistent `opencode serve` process every opencode chat of one vault shares —
// started lazily on the vault's first opencode chat, kept alive for the rest of the process's life,
// never one-per-chat — except that a change to the local-model config (the `OPENCODE_CONFIG_CONTENT`
// it was spawned with) replaces it, once no turn is in flight. The config names the vault's own
// Bismuth MCP (`BISMUTH_VAULT`), and a server carries one config for its whole life, so two open
// vaults never share a server: each rides its own, and a chat's Bismuth tools act on its own vault.
// Every request below carries a `directory` query param.
//
// OPENCODE 2: the same lifecycle serves both majors; only the client differs. opencode 2's `serve`
// prints `server listening on <url>`, guards its `/api` routes with the password this module puts
// in `OPENCODE_SERVER_PASSWORD`, and is driven by opencodeV2Client.ts (the SDK below is opencode 1
// only). Its events carry the session in `data.sessionID`, and its turns end on an event rather
// than on an HTTP response, so a dead stream is announced to every listener (OPENCODE_STREAM_CLOSED).
//
// SDK-vs-raw-HTTP: this module uses @opencode-ai/sdk's TYPED CLIENT (createOpencodeClient) — the
// documented, generated-from-opencode's-own-OpenAPI-schema client, so request/response shapes for the
// calls WE build (session.create, session.prompt, session.abort, the permission-response endpoint)
// stay in sync with opencode's own releases. It deliberately does NOT use the SDK's own
// `createOpencode()` / `createOpencodeServer()` process-spawning helpers: reading their compiled
// source directly (node_modules/@opencode-ai/sdk/dist/server.js) shows they spawn via `cross-spawn`
// with `env: {...process.env}` HARD-CODED into the helper — no way to inject the augmented PATH
// (`claudeWhich.ts`'s `claudeLookupPath`/`claudeSpawnEnv`) every other Bismuth-spawned CLI needs so a
// Finder-launched bundle (a minimal launchd PATH with no Homebrew/nvm dirs) can still find the user's
// `opencode` binary. So this module resolves the binary itself (`whichBinary('opencode')` in claudeWhich.ts) and
// spawns `opencode serve` directly via Bun.spawn + claudeSpawnEnv, exactly like every other driver in
// this codebase (chat.ts, terminal.ts, chatProviders/acp/driver.ts) — then binds the SDK's typed
// client to the resulting URL via createOpencodeClient({baseUrl}). Startup detection mirrors the
// SDK's own createOpencodeServer (read directly, same technique): watch stdout for the "opencode
// server listening on <url>" banner within a timeout; anything else (an old opencode with no `serve`
// subcommand, a parse failure, a timeout) resolves null so the caller falls back to the per-turn
// `run` path rather than breaking the provider.
//
// VISIBILITY GATE (docs/vault/visibility.md): a vault that hides files gets its own `serve` process,
// wrapped by the OS read-deny profile for exactly that vault's hidden set (agentBackends/
// confinement.ts). A process carries one confinement for its whole life, so the slot is keyed by
// (profile, slot key): a vault's turns only ever reach the server that enforces its set, two
// vaults with different sets never share one, and a vault with nothing hidden rides the open slot
// of its own (`opencodeSlotKey`), never a confined one. A hidden-set change is a new key, so the next turn starts a new server; the
// old one, once idle, is stopped (reapIdleServers), as is any open one. opencode keeps its sessions in one
// on-disk store every server reads, so a chat goes on in the same session on the new server.
//
// Event shapes verified LIVE against opencode 1.18.4 (`GET /event`, a real prompt + a real
// permission ask/reply cycle, captured byte-for-byte) differ from @opencode-ai/sdk@1.18.9's
// generated types.gen.d.ts in real, load-bearing ways:
//   - the SDK types declare a permission event as "permission.updated" with a
//     Permission{id,type,pattern,title,...} shape; the LIVE server instead emits "permission.asked"
//     with {id,permission,patterns,metadata,always,tool:{messageID,callID}} — no `type`/`title` at
//     all, "permission" instead of "type", "patterns" (plural, array) instead of "pattern".
//   - the SDK types declare streaming deltas as EventMessagePartUpdated.properties.delta; the LIVE
//     server instead emits a SEPARATE event type, "message.part.delta", shaped
//     {sessionID,messageID,partID,field,delta}.
//   - "permission.replied" carries `requestID`/`reply`, not the SDK's `permissionID`/`response`.
// So event PARSING here and in ./opencodeTranslate.ts treats every event as untyped JSON and reads
// fields defensively (never trusts the SDK's Event union for the WIRE shape). The REQUEST shapes we
// build ourselves — session.create, session.prompt, session.command, session.abort, and
// POST /session/{id}/permissions/{permissionID} — WERE independently verified live to match the
// generated types exactly, so those go through the typed client normally.
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { createOpencodeClient, type OpencodeClient } from '@opencode-ai/sdk'
import {
    confineArgv,
    confinementKey,
    type Confinement,
} from '../../agentBackends/confinement'
import { agentSpawn, claudeSpawnEnv } from '../../claudeWhich'
import { ownGroup, stopLeftGroups, type OwnedGroup } from '../../ownedGroup'
import { opencodeMajor, usesBackgroundService } from './opencodeCli'
import { withInjectedConfig } from './opencodeConfig'
import {
    createOpencodeV2Client,
    type OpencodeV2Client,
} from './opencodeV2Client'

/** What a server spawn needs from the local-model seam: the env (`OPENCODE_CONFIG_CONTENT`) — a
 *  `ResolvedLocal` from agentBackends/localModelProbe.ts satisfies it. */
export type OpencodeLocalEnv = { env: Record<string, string> }

/** The env `opencode serve` is spawned with: the base env (claudeSpawnEnv's) with PWD pinned to the
 *  server's own cwd, plus — when the local model is on — the inline config that declares the `local`
 *  provider. `OPENCODE_CONFIG_CONTENT` outranks the user's own opencode config and merges into it,
 *  and deep-merges over an inherited `OPENCODE_CONFIG_CONTENT` (`withInjectedConfig`), so nothing
 *  the user configured is lost and nothing of theirs is written. Pure. */
export function serverSpawnEnv(
    base: Record<string, string>,
    local?: OpencodeLocalEnv | null,
): Record<string, string> {
    return withInjectedConfig({ ...base, PWD: homedir() }, local?.env)
}

/** Identity of a server's config: the inline config content, or null for none. Two servers with
 *  the same key are interchangeable; a different key means the live one must be replaced. */
export function opencodeServerConfigKey(
    local: OpencodeLocalEnv | null | undefined,
): string | null {
    return local?.env.OPENCODE_CONFIG_CONTENT ?? null
}

/** What to do with the live server when a caller wants config `want` (undefined = no preference,
 *  e.g. an abort or a history read; null = no local config). `turns` = turns in flight on it. */
export function planServerChange(s: {
    live: boolean
    liveKey: string | null
    want: string | null | undefined
    turns: number
}): 'keep' | 'restart' | 'wait' {
    if (!s.live || s.want === undefined || s.want === s.liveKey)
        return s.live ? 'keep' : 'restart'
    return s.turns > 0 ? 'wait' : 'restart'
}

/** The shared server, by the API it speaks: opencode 1 through @opencode-ai/sdk's typed client,
 *  opencode 2 through opencodeV2Client.ts (the SDK cannot drive its `/api` surface). */
export type OpencodeServerHandle =
    | { version: 1; client: OpencodeClient; url: string }
    | { version: 2; client: OpencodeV2Client; url: string }

/** How long to wait for the "opencode server listening on <url>" banner before giving up and
 *  falling back to the per-turn `run` path (an old opencode with no `serve` subcommand, or one
 *  that's simply slow to boot on a loaded machine). */
const STARTUP_TIMEOUT_MS = 8000
/** opencode 1 prints `opencode server listening on <url>`, opencode 2 `server listening on <url>`. */
const LISTEN_BANNER_RE = /(?:^|\s)server listening on\s+(https?:\/\/\S+)/m

type LiveServer = OpencodeServerHandle & {
    proc: ReturnType<typeof Bun.spawn>
}

/** The event a v2 listener receives when the shared event stream ends, so a turn waiting on its
 *  `session.execution.*` end event fails instead of waiting forever. */
export const OPENCODE_STREAM_CLOSED = 'bismuth.opencode.stream-closed'

/** Which server a caller wants. `default` is the chat's server; `compact` is a second one so a
 *  caller can run it under a different config without disturbing the first. */
export type OpencodeProfile = 'default' | 'compact'

/** The slot key of a server with no confinement and no vault. */
const OPEN_KEY = 'open'

/** The slot key of the server a turn runs on. A confined server is keyed by its confinement, which
 *  already names the vault's hidden set. A vault with nothing hidden gets an open slot of its own,
 *  since its server's injected config names that vault's Bismuth MCP; no vault is the bare open slot. */
export function opencodeSlotKey(
    confinement: Confinement | undefined,
    vault?: string,
): string {
    if (confinement && confinement.kind !== 'open')
        return confinementKey(confinement)
    return vault ? `${OPEN_KEY}:${vault}` : OPEN_KEY
}

const isOpenKey = (key: string) =>
    key === OPEN_KEY || key.startsWith(`${OPEN_KEY}:`)

/** The slot a call reaches: its confinement's, else its vault's open slot, else the latest open one. */
function callerSlotKey(
    profile: OpencodeProfile,
    conf: Confinement | null,
    vault: string | undefined,
): string {
    return conf
        ? confinementKey(conf)
        : vault
          ? opencodeSlotKey(undefined, vault)
          : latestOpenKey(profile)
}

/** The open slot of `profile` a caller that names no vault reaches: the one asked for last, so a
 *  history read or an auth call lands on the server the person is using. */
function latestOpenKey(profile: OpencodeProfile): string {
    let best = OPEN_KEY
    let at = -1
    for (const [id, slot] of slots) {
        const [p, key] = id.split('\0')
        if (p !== profile || !isOpenKey(key) || slot.lastUsed <= at) continue
        best = key
        at = slot.lastUsed
    }
    return best
}

/** How long a server may sit with no turn and no caller before it is stopped. A caller holds
 *  a handle only between `ensureOpencodeServer` and registering its listener, well inside this. */
const IDLE_MS = 120_000

/** Everything one (profile, confinement key) server owns. Each is its own slot with the lifecycle
 *  above: lazy start, replacement on a config change once the slot has no turn in flight, one retry
 *  after a crash. */
type Slot = {
    /** The confinement every spawn of this slot carries (null = the open slot). */
    confinement: Confinement | null
    /** When a caller last asked for this slot or a turn on it ended: idle time counts from here. */
    lastUsed: number
    /** The slot's server, once started. */
    live: LiveServer | null
    /** In-flight or settled startup attempt. On the open slot it is deliberately NOT cleared after a
     *  startup FAILURE (an old opencode's inability to `serve` is a static fact about the installed
     *  binary — no point retrying every chat open) — only after a live server later crashes (see
     *  watchExit), so a genuine mid-life crash gets one fresh retry on the next call. A confined
     *  start can fail for a reason that passes, so a confined slot forgets it and the next caller
     *  tries again. */
    starting: Promise<OpencodeServerHandle | null> | null
    /** sessionId -> the current turn's event handler. Registered by chatProviders/opencode.ts right
     *  before it sends a prompt/command, unregistered once that call settles — a session with no
     *  turn in flight has no listener, which is fine: permission asks and streaming deltas only
     *  happen mid-turn. */
    listeners: Map<string, (ev: unknown) => void>
    /** Resolvers parked by a pending replacement until no turn is in flight (see replaceServer). A
     *  turn is "in flight" exactly while its listener is registered. */
    idleWaiters: (() => void)[]
    /** The config key + env the live (or in-flight) server was started with — kept past a crash so
     *  a bare `ensureOpencodeServer(bin)` after one restarts it with the same local model. */
    liveKey: string | null
    lastLocal: OpencodeLocalEnv | null
    /** A replacement waiting on running turns; every caller that wants a different config queues
     *  on it. */
    replacing: Promise<void> | null
}

const slots = new Map<string, Slot>()
function slotFor(
    profile: OpencodeProfile,
    key: string = OPEN_KEY,
    confinement: Confinement | null = null,
): Slot {
    const id = `${profile}\0${key}`
    let slot = slots.get(id)
    if (!slot) {
        slot = {
            confinement,
            lastUsed: Date.now(),
            live: null,
            starting: null,
            listeners: new Map(),
            idleWaiters: [],
            liveKey: null,
            lastLocal: null,
            replacing: null,
        }
        slots.set(id, slot)
        startReaper()
    }
    slot.confinement ??= confinement
    return slot
}

let reaper: ReturnType<typeof setInterval> | null = null
function startReaper(): void {
    if (reaper) return
    reaper = setInterval(() => reapIdleServers(), 15_000)
    reaper.unref?.()
}

/** Stop every server, open or confined, that has had no turn and no caller for `idleMs`, and forget
 *  its slot; the next call for that key starts a fresh one. A slot still starting, and an open slot
 *  whose start failed (its settled `starting` is the remembered failure), are kept. Returns how many
 *  it stopped. */
export function reapIdleServers(
    now = Date.now(),
    idleMs = IDLE_MS,
): number {
    let n = 0
    for (const [id, slot] of [...slots]) {
        if (slot.listeners.size > 0 || slot.replacing) continue
        if (slot.starting && !slot.live) continue
        if (now - slot.lastUsed < idleMs) continue
        if (slot.live) stopServer(slot.live.proc)
        slot.live = null
        slot.starting = null
        slots.delete(id)
        n++
    }
    return n
}

/** `key` is the slot key (`opencodeSlotKey`) of the server the turn runs on; omitted is the bare
 *  open slot. */
export function registerOpencodeServerListener(
    sessionId: string,
    handler: (ev: unknown) => void,
    profile: OpencodeProfile = 'default',
    key: string = OPEN_KEY,
): () => void {
    const slot = slotFor(profile, key)
    slot.listeners.set(sessionId, handler)
    return () => {
        if (slot.listeners.get(sessionId) === handler)
            slot.listeners.delete(sessionId)
        slot.lastUsed = Date.now()
        if (slot.listeners.size === 0) {
            const waiting = slot.idleWaiters.splice(0)
            for (const wake of waiting) wake()
        }
    }
}

function whenNoTurnActive(slot: Slot): Promise<void> {
    if (slot.listeners.size === 0) return Promise.resolve()
    return new Promise(resolve => slot.idleWaiters.push(resolve))
}

/** Pull the opencode session id out of one raw event, whatever shape it turns out to carry — the
 *  live server's own field naming already drifted from its generated types once (see top-of-file
 *  note), so this stays defensive rather than trusting any single shape. Exported for unit testing. */
export function opencodeServerEventSessionId(raw: unknown): string | null {
    if (!raw || typeof raw !== 'object') return null
    const ev = raw as Record<string, unknown>
    // opencode 1 nests an event's payload under `properties`, opencode 2 under `data`.
    const props = (
        ev.properties && typeof ev.properties === 'object'
            ? ev.properties
            : ev.data && typeof ev.data === 'object'
              ? ev.data
              : ev
    ) as Record<string, unknown>
    if (typeof props.sessionID === 'string' && props.sessionID)
        return props.sessionID
    const part = (
        props.part && typeof props.part === 'object' ? props.part : null
    ) as Record<string, unknown> | null
    if (part && typeof part.sessionID === 'string' && part.sessionID)
        return part.sessionID
    const info = (
        props.info && typeof props.info === 'object' ? props.info : null
    ) as Record<string, unknown> | null
    if (info && typeof info.sessionID === 'string' && info.sessionID)
        return info.sessionID
    if (
        info &&
        typeof info.id === 'string' &&
        info.id &&
        typeof ev.type === 'string' &&
        ev.type.startsWith('session.')
    )
        return info.id
    return null
}

/** Consume an already-ESTABLISHED global event stream for the lifetime of the process, dispatching
 *  each event to whichever session's listener (if any) is currently registered. ONE subscription for
 *  the whole server — every chat/vault this core process hosts shares it (the `directory` on the
 *  underlying GlobalEvent is not needed for routing since we dispatch by opencode session id, which
 *  is already globally unique). Self-heals nothing on stream death: the next ensureOpencodeServer()
 *  caller gets a fresh server + a fresh subscription; any turn in flight against the dead server just
 *  sees its own session.prompt()/command() call reject naturally. Deliberately takes the STREAM, not
 *  the handle, and is never awaited by ensureOpencodeServer — see subscribeToEvents below for why the
 *  SUBSCRIBE step (not this consume loop) is what callers actually need to wait for. */
async function consumeEvents(
    slot: Slot,
    handle: LiveServer,
    stream: AsyncGenerator<unknown>,
    already: unknown[] = [],
): Promise<void> {
    const dispatch = (gev: unknown) => {
        const g = gev as { payload?: unknown } | null
        const payload =
            g && typeof g === 'object' && 'payload' in g ? g.payload : gev
        const sid = opencodeServerEventSessionId(payload)
        if (sid) slot.listeners.get(sid)?.(payload)
    }
    try {
        for (const ev of already) dispatch(ev)
        for await (const gev of stream) {
            if (slot.live !== handle) return // superseded by a restart
            dispatch(gev)
        }
    } catch {
        /* stream torn down (server exit/network hiccup) — handled by watchExit below */
    }
    // An opencode 2 turn ends only on an event, so every turn in flight is told the stream is gone.
    if (handle.version === 2)
        for (const handler of [...slot.listeners.values()])
            handler({ type: OPENCODE_STREAM_CLOSED })
}

/** Open the global event SUBSCRIPTION and return once it's established (the SDK's `global.event()`
 *  resolves only after the SSE connection is live, before any events have necessarily arrived) —
 *  AWAITED by ensureOpencodeServer before it hands a handle to its first caller, so a turn sent the
 *  moment the server becomes available can never race the subscription itself (only ever a
 *  near-zero-cost concern in practice, but cheap to close outright rather than rely on timing). The
 *  actual event consumption then runs detached (consumeEvents, fire-and-forget) for the rest of the
 *  server's life. */
async function subscribeToEvents(
    slot: Slot,
    handle: LiveServer,
): Promise<void> {
    if (handle.version === 2) {
        const stream = handle.client.events()
        // opencode 2 sends `server.connected` the moment the stream opens, so the first event is
        // the subscription's proof of life.
        const first = await stream.next()
        void consumeEvents(slot, handle, stream, first.done ? [] : [first.value])
        return
    }
    const { stream } = await handle.client.global.event()
    void consumeEvents(slot, handle, stream)
}

/** If the live server process exits on its own (crash, killed out-of-band), drop the cached handle
 *  so the NEXT ensureOpencodeServer() call spawns a fresh one rather than returning a dead client
 *  forever. A deliberate stop() (process shutdown) also exits the child, but by then nothing calls
 *  ensureOpencodeServer() again, so this is harmless either way. */
function watchExit(slot: Slot, handle: LiveServer): void {
    handle.proc.exited
        .then(() => {
            if (slot.live === handle) {
                slot.live = null
                slot.starting = null
            }
        })
        .catch(() => {})
}

/** Every `opencode serve` this process started that has not exited yet, open, confined or still
 *  starting, so a stop reaches a server that has no slot handle yet. */
const spawned = new Map<ReturnType<typeof Bun.spawn>, OwnedGroup>()

/** Stops a server with all it started: the installed `opencode` can be a script that runs the real one. */
const stopServer = (proc: ReturnType<typeof Bun.spawn>): void => spawned.get(proc)?.stop()

/** Read a server's stderr to its end, so a full pipe never stops it, and give back the line that says
 *  why it stopped, out of its first 4,000 characters. */
async function readErrors(stream: ReadableStream<Uint8Array>): Promise<string> {
    let head = ''
    const decoder = new TextDecoder()
    try {
        for await (const chunk of stream)
            if (head.length < 4000) head += decoder.decode(chunk, { stream: true })
    } catch {
        /* torn down with the process */
    }
    const lines = head.split('\n').map(l => l.trim()).filter(Boolean)
    return (lines.find(l => /error/i.test(l)) ?? lines.at(-1) ?? '').slice(0, 300)
}

/** Spawn `opencode serve --port 0` and resolve once its listening banner appears on stdout (or null
 *  on any failure/timeout) — same detection technique @opencode-ai/sdk's own createOpencodeServer
 *  uses (dist/server.js), reimplemented here so the spawn itself goes through Bun.spawn +
 *  claudeSpawnEnv (augmented PATH) instead of cross-spawn + bare process.env. */
function spawnAndWaitForBanner(
    bin: string,
    env: Record<string, string>,
    version: 1 | 2,
    confinement: Confinement | null,
): Promise<LiveServer | null> {
    // opencode 2 guards its API with a password it reads from the env (and strips from every child
    // it spawns); a fresh random one per server keeps it private to this core process.
    const password = randomBytes(24).toString('base64url')
    if (version === 2) env = { ...env, OPENCODE_SERVER_PASSWORD: password }
    return new Promise(resolve => {
        // The chat goes on in run mode after a failed start, so the log is the one place that says why.
        const failed = (why: string) =>
            console.warn(
                `[opencode] ${confinement ? 'the server of a vault that hides files' : 'the server'} did not start: ${why}`,
            )
        let proc: ReturnType<typeof Bun.spawn>
        try {
            const started = agentSpawn(bin, ['serve', '--port', '0', '--hostname', '127.0.0.1'])
            proc = Bun.spawn(
                confinement ? confineArgv(started.cmd, confinement) : started.cmd,
                {
                    ...started.options,
                    // The server's own cwd is inconsequential — every request scopes itself via a `directory`
                    // query param (verified live: session/message/prompt/abort/permissions/config/command all
                    // accept it) — but Bun.spawn needs SOME existing directory; homedir() avoids coupling
                    // server startup to whichever vault happens to open a chat first.
                    cwd: homedir(),
                    // leads a group of its own, which ends with this process (ownedGroup.ts)
                    detached: process.platform !== 'win32',
                    stdout: 'pipe',
                    stderr: 'pipe',
                    // "chat": every session this shared server ever hosts is a chat session (the daemon has no
                    // opencode integration — see catalog.ts's OPENCODE.capabilities.daemon) — stamped so the
                    // CLI-dispatch visibility gate (core/src/visibilityCliGate.ts) can tell any `bismuth` Bash
                    // call this process's own children make from the vault owner's (unstamped) ones.
                    //
                    // PWD: homedir() — matches `cwd` above explicitly. Bun's `cwd` option chdir()s the child but
                    // does NOT update an inherited `PWD` env var, and `opencode run` was found LIVE to trust a
                    // stale `PWD` over the real working directory for its own tool calls (see opencode.ts's
                    // `opencodeSpawnEnv`, the per-turn RUN-mode equivalent of this same fix) — harmless here
                    // either way (every server-mode request scopes itself via its own `directory` query param,
                    // not process cwd), but cheap insurance against depending on that distinction staying true.
                    env,
                },
            )
        } catch (e) {
            failed(e instanceof Error ? e.message : String(e))
            resolve(null)
            return
        }

        const errors = readErrors(proc.stderr as ReadableStream<Uint8Array>)
        spawned.set(proc, ownGroup(proc))
        void proc.exited.finally(() => spawned.delete(proc))

        let settled = false
        const finish = (result: LiveServer | null) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve(result)
        }
        /** A process of the server's own can hold stderr open after it, so the wait for it ends. */
        const exited = async () => {
            if (settled) return
            finish(null)
            const code = await proc.exited
            const said = await Promise.race([errors, Bun.sleep(1000).then(() => '')])
            failed(`${proc.signalCode ?? `exit ${code}`}${said ? `, ${said}` : ''}`)
        }

        const timer = setTimeout(() => {
            failed(`no address after ${STARTUP_TIMEOUT_MS / 1000} s`)
            stopServer(proc)
            finish(null)
        }, STARTUP_TIMEOUT_MS)

        void (async () => {
            let pending = ''
            const decoder = new TextDecoder()
            try {
                for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
                    if (settled) return
                    pending += decoder.decode(chunk, { stream: true })
                    const m = pending.match(LISTEN_BANNER_RE)
                    if (m) {
                        const url = m[1]
                        finish(
                            version === 2
                                ? {
                                      version,
                                      client: createOpencodeV2Client(
                                          url,
                                          password,
                                      ),
                                      url,
                                      proc,
                                  }
                                : {
                                      version,
                                      client: createOpencodeClient({
                                          baseUrl: url,
                                      }),
                                      url,
                                      proc,
                                  },
                        )
                        return
                    }
                }
            } catch {
                /* stdout torn down before the banner appeared */
            }
            // Stream ended (process exited) without ever printing the banner — unsupported/broken CLI.
            void exited()
        })()

        proc.exited.then(exited, exited)
    })
}

function startServer(
    slot: Slot,
    bin: string,
    local: OpencodeLocalEnv | null,
): Promise<OpencodeServerHandle | null> {
    slot.liveKey = opencodeServerConfigKey(local)
    slot.lastLocal = local
    const env = serverSpawnEnv(
        claudeSpawnEnv(process.env, 'chat') as Record<string, string>,
        local,
    )
    const attempt = (async () => {
        await stopLeftGroups().catch(e => console.error('[opencode] could not look for servers left behind', e))
        const version = usesBackgroundService(await opencodeMajor(bin)) ? 2 : 1
        const handle = await spawnAndWaitForBanner(
            bin,
            env,
            version,
            slot.confinement,
        )
        if (!handle) return null
        slot.live = handle
        watchExit(slot, handle)
        // Awaited: see subscribeToEvents's note on why the SUBSCRIBE step (not the consume loop) must
        // land before any caller gets to send a turn. Best-effort: a subscribe failure doesn't fail
        // server startup itself (session.prompt's own response is still authoritative for turn
        // completion — see opencode.ts's runTurnServer), it just means no live deltas/permission asks
        // for whatever's in flight until a later successful subscribe (there is no retry loop here;
        // this is judged good-enough for a same-machine localhost connection that just proved itself
        // reachable by printing its own listening banner moments ago).
        await subscribeToEvents(slot, handle).catch(() => {})
        const { proc: _proc, ...rest } = handle
        return rest as OpencodeServerHandle
    })()
    slot.starting = attempt
    if (slot.confinement)
        void attempt.then(handle => {
            if (!handle && slot.starting === attempt) slot.starting = null
        })
    return attempt
}

/** Replace the shared server with one carrying `local`. Waits for any in-flight turn on the old
 *  server to settle first (the old server keeps serving that turn), then kills it and starts anew. */
function replaceServer(
    slot: Slot,
    bin: string,
    local: OpencodeLocalEnv | null,
): Promise<OpencodeServerHandle | null> {
    const prior = slot.starting
    const swap = (async () => {
        await prior?.catch(() => null)
        await whenNoTurnActive(slot)
        const old = slot.live
        slot.live = null
        slot.starting = null
        if (old) stopServer(old.proc)
    })()
    const pending: Promise<void> = swap.finally(() => {
        if (slot.replacing === pending) slot.replacing = null
    })
    slot.replacing = pending
    return swap.then(() => startServer(slot, bin, local))
}

/**
 * Lazily start the one shared opencode server for this core process, or return the already-running
 * one. `bin` is only consulted on the FIRST successful spawn attempt for the process's lifetime (or
 * again after a genuine mid-life crash) — resolves null when the installed opencode can't serve
 * (old CLI, spawn failure, banner timeout), so callers fall back to the per-turn `run` path.
 *
 * `confinement` picks the slot: omitted or `open` is the open server; a wrapped or codex confinement
 * is the server that process was spawned under, one per hidden set, so a caller never lands on a
 * server enforcing a different set. A refused confinement rejects: nothing is spawned unprotected.
 *
 * `local` is the local-model env the CALLER wants the server to carry: omitted = no preference (turn
 * calls, aborts, history reads just use whatever is live); `null` = none; an object = that config.
 * When it differs from the live server's, the server is replaced — immediately if no turn is in
 * flight, else once the running turn settles (this call waits for that), so a turn is never cut off.
 *
 * `seed` is the config a caller that passes no `local` wants a NEW server to start with: a slot that
 * was reaped or never started has no remembered config, and a turn must not start its server bare.
 * It is used only when the slot has none of its own.
 *
 * `vault` picks the open slot: each vault's server carries that vault's Bismuth MCP. A call that
 * names none reaches the open server asked for last. A confined slot is already one per vault.
 */
export function ensureOpencodeServer(
    bin: string,
    local?: OpencodeLocalEnv | null,
    profile: OpencodeProfile = 'default',
    confinement?: Confinement,
    seed?: OpencodeLocalEnv | null,
    vault?: string,
): Promise<OpencodeServerHandle | null> {
    if (confinement?.kind === 'refused')
        return Promise.reject(new Error(confinement.message))
    const conf = confinement && confinement.kind !== 'open' ? confinement : null
    const slot = slotFor(
        profile,
        callerSlotKey(profile, conf, vault),
        conf,
    )
    slot.lastUsed = Date.now()
    if (
        slot.replacing &&
        local !== undefined &&
        opencodeServerConfigKey(local) !== slot.liveKey
    ) {
        // A replacement is pending: queue behind it, then re-evaluate against the server it leaves.
        return slot.replacing.then(() =>
            ensureOpencodeServer(bin, local, profile, confinement, seed, vault),
        )
    }
    const plan = planServerChange({
        live: !!slot.starting,
        liveKey: slot.liveKey,
        want: local === undefined ? undefined : opencodeServerConfigKey(local),
        turns: slot.listeners.size,
    })
    if (plan === 'keep')
        return slot.starting as Promise<OpencodeServerHandle | null>
    if (!slot.starting)
        return startServer(
            slot,
            bin,
            local === undefined ? (slot.lastLocal ?? seed ?? null) : local,
        )
    return replaceServer(slot, bin, local ?? null)
}

/** The running server of a slot (nothing is started), or null. Used to stop old work on the server
 *  of a previous hidden set. */
export function liveOpencodeServer(
    profile: OpencodeProfile,
    confinement?: Confinement,
    vault?: string,
): Promise<OpencodeServerHandle | null> {
    const conf =
        confinement &&
        confinement.kind !== 'open' &&
        confinement.kind !== 'refused'
            ? confinement
            : null
    const slot = slots.get(`${profile}\0${callerSlotKey(profile, conf, vault)}`)
    if (!slot?.live || !slot.starting) return Promise.resolve(null)
    return slot.starting.catch(() => null)
}

/** Pids of the `opencode serve` processes still running that this process started (tests assert
 *  that none is left behind). */
export function runningOpencodeServerPids(): number[] {
    return [...spawned.keys()].map(p => p.pid)
}

/** Kill every slot's `opencode serve` and forget it, so the next ensure starts afresh. `bun test`
 *  never fires `process.on('exit')`, so a test that starts real servers calls this in `afterAll`. */
export function stopAllOpencodeServers(): void {
    for (const server of spawned.values()) server.stop()
    for (const [id, slot] of [...slots]) {
        slot.live = null
        slot.starting = null
        if (id.split('\0')[1] !== OPEN_KEY) slots.delete(id)
    }
}

// Never leave an orphaned `opencode serve` running past this core process's own life. A core that is killed runs no
// handler: ownedGroup.ts stops its servers then.
let shuttingDown = false
function shutdownAll(): void {
    if (shuttingDown) return
    shuttingDown = true
    stopAllOpencodeServers()
}
process.on('exit', shutdownAll)
