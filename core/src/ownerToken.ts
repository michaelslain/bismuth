// core/src/ownerToken.ts
// The per-boot owner token: a random value minted when core starts, held in memory and in this
// vault's 0600 run record, never durable. Every request to core presents a credential derived from
// it (server/access.ts), which identifies the vault's own app/CLI (the OWNER); a request without
// one is refused at the gate. A credential may lower itself to a stricter channel, chat or daemon,
// with `X-Bismuth-Channel`; the channel then gets the SAME visibility filter that already gates
// Claude's own tools, so the HTTP surface never shows an agent more than the tool-level gate does.
//
// The token is compared in constant time ({@link tokenMatches}). The server binds to 127.0.0.1
// only (server.ts), so the callers it sees are processes on this machine; the threat model is
// "Bismuth's own agent process reads more than its tool gate allows" — see the module doc in
// visibility.ts for the full scope.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { removeEnvVar, spawnWithCurrentEnv } from './processEnv'
import { runRegistryDir } from './runRegistry'
import { isShellKey, isShellRoute } from './shellKey'

/** Which caller a request identifies as, resolved by {@link resolveRequestChannel}. */
export type RequestChannel = 'owner' | 'chat' | 'daemon'

const TOKEN_HEADER = 'x-bismuth-token'
export const CHANNEL_HEADER = 'x-bismuth-channel'

/** True when `presented` is `token`, compared in constant time (both are hashed first, so a
 *  different length leaks nothing). An empty `token` matches nothing. */
export function tokenMatches(presented: string | null, token: string): boolean {
    if (!token || presented === null) return false
    const digest = (s: string) => createHash('sha256').update(s).digest()
    return timingSafeEqual(digest(presented), digest(token))
}

/** The routes that run one ai turn over what a chat may read, as `<METHOD> <path>`: what the
 *  {@link agentAskKey} opens. */
export const ASK_ROUTES: ReadonlySet<string> = new Set(['POST /ask', 'POST /find-ai'])

/** The route that writes a setting for an agent whose sandbox closes `.settings`, refusing what is the person's alone
 *  (settingsGuard.ts). Both agent keys open it. */
export const AGENT_SETTINGS_ROUTES: ReadonlySet<string> = new Set(['POST /agent/settings'])

/** The only routes the {@link agentAppKey} opens, as `<METHOD> <path>`: the app's windows, PDF
 *  rendering, `bismuth search`'s blended search, which applies the chat channel's deny list, the
 *  {@link AGENT_SETTINGS_ROUTES} and the {@link ASK_ROUTES} (server/access.ts). */
export const AGENT_ROUTES: ReadonlySet<string> = new Set([
    'GET /ui/windows',
    'POST /ui/command',
    'POST /render/pdf',
    'POST /search/hybrid',
    ...AGENT_SETTINGS_ROUTES,
    ...ASK_ROUTES,
])

/** True when the agent app key opens `method` `path` (a query string is ignored). */
export function agentRoute(method: string, path: string): boolean {
    const pathname = '/' + path.replace(/^\/+/, '').split(/[?#]/)[0]
    return AGENT_ROUTES.has(`${method.toUpperCase()} ${pathname}`)
}

/** The header an agent's shell presents its {@link agentAppKey} in. */
export const AGENT_KEY_HEADER = 'x-bismuth-agent-key'

/** The key a chat's sandboxed shell is handed so `bismuth app …` reaches the app: derived from the
 *  owner token, so it dies with this boot, and accepted only on the few routes server/access.ts
 *  lists for it, always as the `chat` channel. It never opens anything the owner token alone does. */
export function agentAppKey(token: string): string {
    return token ? createHmac('sha256', token).update('agent-app').digest('hex') : ''
}

/** The key an agent that runs whole inside Bismuth's sandbox is handed (opencode, Goose), so its `bismuth
 *  ask` and `find` reach an ai turn it cannot start itself. It opens {@link ASK_ROUTES} and
 *  {@link AGENT_SETTINGS_ROUTES} and nothing else, always as the `chat` channel. */
export function agentAskKey(token: string): string {
    return token ? createHmac('sha256', token).update('agent-ask').digest('hex') : ''
}

/** Reads the owner token the process was started with and removes it, and the frontend's copy
 *  `VITE_OWNER_TOKEN`, from the process environment, so no shell, agent or tool this process spawns
 *  inherits either (processEnv.ts says why a plain `delete` is not enough). Call it first thing in
 *  a standalone entry, before anything is spawned. */
export function takeOwnerTokenFromEnv(): string | undefined {
    const token = process.env.BISMUTH_OWNER_TOKEN || undefined
    let removed = false
    for (const name of ['BISMUTH_OWNER_TOKEN', 'VITE_OWNER_TOKEN']) {
        if (process.env[name] === undefined) continue
        removeEnvVar(name)
        removed = true
    }
    if (removed) spawnWithCurrentEnv()
    return token
}

/** Mint a fresh random token for one server boot. Never written anywhere but the run record
 *  (see runRegistry.ts's `writeRunRecord`, which the server calls with this value) — held in
 *  memory for the process lifetime, nothing durable, nothing shared across vaults/boots. */
export function mintOwnerToken(): string {
    return randomBytes(32).toString('hex')
}

/**
 * PURE. Resolve which channel a request presents as.
 *
 * - A valid credential, either the `X-Bismuth-Token` header matching this boot's token or a valid
 *   per-URL signature (`signed`, decided by server/access.ts), is the `"owner"`: the vault's own
 *   app/editor/CLI, unfiltered. An empty `token` matches nothing, so a misconfigured boot fails
 *   CLOSED, never open.
 * - A valid credential plus `X-Bismuth-Channel: chat|daemon` is that stricter channel: a caller
 *   holding the credential can lower itself (the relay hooks do, for recall). It never raises one.
 * - Without a valid credential, an `X-Bismuth-Channel: chat` header is honored as-is and every
 *   other case resolves to `"daemon"`, the stricter of the two non-owner tiers (mirrors the
 *   fail-safe default `mcpChannel()` uses for the MCP memory tools). The gate refuses such a
 *   request before any route runs; this keeps a direct caller of a handler on the tightest filter.
 *
 * `headers` takes anything with a `.get(name)` method so this stays trivially testable with a
 * plain `Map`/`Headers`/`Request`.
 */
export function resolveRequestChannel(
    headers: Pick<Headers, 'get'>,
    token: string,
    signed = false,
): RequestChannel {
    const channel = headers.get(CHANNEL_HEADER)
    if (signed || tokenMatches(headers.get(TOKEN_HEADER), token)) {
        return channel === 'chat' || channel === 'daemon' ? channel : 'owner'
    }
    return channel === 'chat' ? 'chat' : 'daemon'
}

/** The channel of a request with the key of an agent's shell: the person's own on the few routes of its CLI, `chat` on any
 *  other, and `daemon` where it says so. */
export function shellChannel(headers: Pick<Headers, 'get'>, method: string, pathname: string): RequestChannel {
    const channel = headers.get(CHANNEL_HEADER)
    if (channel === 'chat' || channel === 'daemon') return channel
    return isShellRoute(method, pathname) ? 'owner' : 'chat'
}

/** Set on every GET answered to an agent channel, naming it: the CLI takes an answer without it for one from a
 *  core that filters fewer routes than server/agentRoutes.ts lists. */
export const FILTERED_HEADER = 'x-bismuth-filtered'

/** The channel a request that already passed the access gate asks as, for code that holds no token: an agent's key
 *  is always chat, and `X-Bismuth-Channel` lowers the owner's credential. */
export function claimedChannel(headers: Pick<Headers, 'get'>, method: string, pathname: string): RequestChannel {
    if (headers.get(AGENT_KEY_HEADER) !== null) return 'chat'
    if (isShellKey(headers.get(TOKEN_HEADER))) return shellChannel(headers, method, pathname)
    const channel = headers.get(CHANNEL_HEADER)
    return channel === 'chat' || channel === 'daemon' ? channel : 'owner'
}

/**
 * The folder of the run records (see runRegistry.ts), each of which carries the token of one running
 * core, whichever vault it serves. The whole folder is folded into every channel's deny plan alongside
 * `.git` (visibility.ts's `sandboxDenyRead` appends `.git` for the identical reason), so a record written
 * after the agent started is held as well. Nothing an agent runs needs the folder: the CLI takes a
 * registry it cannot open for an empty one.
 *
 * WIRING, as it now stands. `visibility.ts`'s {@link buildSandboxDenyPaths} is the single
 * composition point, and all three agent spawns resolve their read-deny list from it:
 * `chat.ts`'s `buildChatSandboxOption`, `daemon/src/daemon/session.ts`'s `buildQueryOptions` (via
 * that workspace's ported mirror — the daemon cannot import `@bismuth/core`; a parity test in
 * `core/test/ownerToken.test.ts` pins the two path computations together), and
 * `agentBackends/sandboxWrapper.ts` for the non-Claude backends. No agent spawn composes a
 * deny-read list any other way.
 *
 * It rides the `entries.length > 0` gate, NOT unconditionally, because there is nowhere else for
 * it to ride: an unrestricted vault is spawned with no sandbox option at all, so a token path
 * emitted for it would be discarded, and an unrestricted vault has no note to withhold from its agents.
 *
 * The Read and Grep tools are not sandboxed, so the folder is in `managedSettings.permissions.deny`
 * too (visibility.ts's `buildAgentDeny`), and the sandbox, on with `failIfUnavailable: true`
 * whenever this deny applies, is what stops a Bash `cat`.
 */
export function ownerTokenDenyPath(): string {
    return runRegistryDir()
}

/**
 * Every absolute spelling of {@link ownerTokenDenyPath} — the form a deny list takes, mirroring
 * `DenyEntry.aliases`/`absForms` in visibility.ts.
 *
 * A deny path that names a file or folder through a symlink is a SILENT NO-OP. Seatbelt resolves symlinks
 * before matching, so `(deny file-read* (subpath "/var/folders/…/rec.json"))` does not stop
 * `cat /var/folders/…/rec.json` when `/var` is a symlink to `/private/var`; only the canonical
 * spelling of the same path denies it. This is the same
 * hazard `walkDenyEntries` already canonicalizes the vault root against, and it reaches the run
 * record through both supported spellings of its directory: `BISMUTH_RUN_DIR`, and a `homedir()`
 * that is itself behind a link. Both forms are emitted rather than the canonical one alone, so a
 * caller comparing strings (rather than opening files) still recognizes the path it was given.
 */
export function ownerTokenDenyPaths(): string[] {
    const raw = ownerTokenDenyPath()
    const canonical = canonicalize(raw)
    return canonical === raw ? [raw] : [raw, canonical]
}

/** `raw` with symlinks resolved, or `raw` unchanged when it cannot be resolved. Falls back to resolving
 *  the folder above when `raw` itself is absent (no core has booted yet): that folder is what carries the
 *  `/var` → `/private/var` class of link, so its canonical form plus the untouched basename is the same
 *  answer. */
function canonicalize(raw: string): string {
    try {
        return realpathSync(raw)
    } catch {
        try {
            return join(realpathSync(dirname(raw)), basename(raw))
        } catch {
            return raw
        }
    }
}
