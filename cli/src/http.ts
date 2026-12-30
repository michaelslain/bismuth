// Shared HTTP helper for the CLI command groups that talk to a RUNNING server
// (api.ts, app.ts, gcal.ts, relay.ts, chat.ts, update.ts). Everything else in the CLI works
// headlessly; these hit live routes and therefore need one small fetch wrapper. Kept
// dependency-light so any server-talking group can import a stable contract.
import { readFileSync } from 'node:fs'
import { fail, flag, optionalVault } from './args'
import { resolveRunRegistryBase, runRegistryBlocked, tokenForPort } from '../../core/src/runRegistry'
import { AGENT_KEY_HEADER, agentRoute, FILTERED_HEADER } from '../../core/src/ownerToken'
import type { VisibilityChannel } from '../../core/src/visibility'
import { writerHeader } from '../../core/src/commandWriter'
import { proxiedFetch, sandboxProxy } from './sandboxRequest'

/** Builds the "could not reach" message for a failed connection to `base`. Lets each
 *  caller keep its own wording (e.g. "server" vs "Bismuth app") while sharing `call`. */
export type UnreachableLabel = (base: string) => string

/** The `unreachable` wording shared by the groups that name the feature that needs a server:
 *  `needsServer('relay list needs a running server')`. `what` is the sentence fragment before the
 *  "(`bismuth serve`, or the app)" hint. */
export const needsServer =
    (what: string): UnreachableLabel =>
    base =>
        `could not reach a running Bismuth server at ${base} — ${what} (\`bismuth serve\`, or the app) — pass --api <url> or start one`

/** What a shell the sandbox keeps from the run registry is told: it cannot learn the app's port or
 *  its owner token, so no request it makes can succeed, while the bismuth_cli MCP tool runs outside
 *  the sandbox and can. */
const SANDBOXED_SHELL_MESSAGE =
    'this shell is sandboxed because the vault hides notes, so it cannot reach the running app; call the bismuth_cli MCP tool with the same arguments'

/** Resolve the running core's base URL: --api <url> → BISMUTH_API → CLAUDE_RELAY_URL → run-registry
 *  (~/.bismuth/run, matched by --vault/BISMUTH_VAULT, else the single running core) → :4321.
 *  A registry the sandbox denies fails here with {@link SANDBOXED_SHELL_MESSAGE} instead of
 *  guessing :4321: the packaged app picks a random port, and the core refuses a request that
 *  carries no owner token. */
export function resolveCore(args: string[]): string {
    const explicit =
        flag(args, 'api') ??
        process.env.BISMUTH_API ??
        process.env.CLAUDE_RELAY_URL
    if (explicit) return explicit.replace(/\/+$/, '')
    const vault = optionalVault(args)
    const fromRegistry = resolveRunRegistryBase(vault)
    if (fromRegistry) return fromRegistry
    if (runRegistryBlocked()) return fail(SANDBOXED_SHELL_MESSAGE)
    return 'http://localhost:4321'
}

/** Loopback hostnames a run record's token may ever be attached to. `new URL(...).hostname`
 *  never carries brackets, even for a literal IPv6 host, so "::1" (not "[::1]") is the form
 *  that matches. A `--api`/`BISMUTH_API` pointed anywhere else — a LAN IP, a remote host —
 *  never gets a token attached, even if its port happens to collide with a locally running
 *  core's: this is a per-boot secret for THIS machine's own core and must never leave it. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * The owner token (core/src/ownerToken.ts) for whichever LOCAL core is listening at `base`,
 * or undefined.
 *
 * `base` is always a bare "http://host:port" resolved by the caller (resolveCore()/apiBase()
 * in the command groups) — never a vault path — so the only way to find "this boot's" token
 * is to match the PORT against the run registry (core/src/runRegistry.ts's
 * ~/.bismuth/run/*.json, one record per running core, each carrying the per-boot random token
 * ownerToken.ts mints on startup and server.ts writes into the record). No vault needs
 * threading through call()'s callers: whichever record's port matches `base` is the exact
 * core this request is about to hit.
 *
 * FAILS SAFE, NEVER FABRICATES: a missing run dir, an unreadable/malformed record, a live
 * core whose record carries no `token` field, or a `base` that doesn't parse as a URL / isn't a
 * loopback host — all resolve to `undefined`. `call()` then sends NO token header at all, and the
 * server's gate answers 401, which `call()` turns into {@link REFUSED_MESSAGE}. This function must
 * never guess or invent a token: "no header" is the only sound fallback.
 */
function ownerTokenFor(base: string): string | undefined {
    let url: URL
    try {
        url = new URL(base)
    } catch {
        return undefined
    }
    if (!LOOPBACK_HOSTS.has(url.hostname)) return undefined
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    if (!Number.isFinite(port)) return undefined
    try {
        return tokenForPort(port)
    } catch {
        // readRunRecords() is already internally tolerant (missing dir / malformed file / no
        // liveness), but this call site must never let a token lookup crash a CLI invocation.
        return undefined
    }
}

/** What a chat's sandboxed shell is told when it asks the app for more than the agent app key opens. */
const AGENT_REFUSED_MESSAGE =
    'this sandboxed shell can only drive the app\'s windows (`bismuth app …`), render PDFs and run `bismuth search`, `ask` and `find`; call the bismuth_cli MCP tool with the same arguments'

/** The credential header for a request to `base`: the owner token when the run registry has one,
 *  else the agent app key a chat's sandboxed shell was handed (`BISMUTH_AGENT_KEY`, chat/spawn.ts),
 *  for a loopback core only. */
function credentialHeaders(base: string, method = 'GET'): { headers: Record<string, string>; agent: boolean } {
    const token = ownerTokenFor(base)
    // what the core writes for a command is judged as what the command writes itself
    if (token) return { headers: { 'x-bismuth-token': token, ...(method !== 'GET' && writerHeader()) }, agent: false }
    const key = process.env.BISMUTH_AGENT_KEY
    if (!key || !isLoopback(base)) return { headers: {}, agent: false }
    return { headers: { [AGENT_KEY_HEADER]: key }, agent: true }
}

/** True when a request to `base` would carry the agent app key: no owner token is readable here,
 *  and a chat's sandboxed shell was handed the key. Such a shell cannot start Chrome either. */
export function usesAgentKey(base: string): boolean {
    return credentialHeaders(base).agent
}

function isLoopback(base: string): boolean {
    try {
        return LOOPBACK_HOSTS.has(new URL(base).hostname)
    } catch {
        return false
    }
}

/** fetch, or the sandbox's proxy for a request carrying the agent app key (sandboxRequest.ts). */
function send(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; timeoutMs?: number },
    agent: boolean,
): Promise<Response> {
    const proxy = agent ? sandboxProxy() : undefined
    if (proxy) return proxiedFetch(proxy, url, init)
    return fetch(url, {
        method: init.method,
        headers: Object.keys(init.headers).length > 0 ? init.headers : undefined,
        body: init.body,
        signal: init.timeoutMs !== undefined ? AbortSignal.timeout(init.timeoutMs) : undefined,
    })
}

const REFUSED_MESSAGE =
    'the running Bismuth refused the request because the CLI could not find its token — restart Bismuth, or run this command as the same user that started it'

/** The readable part of an error response body: the `error` string of a JSON `{ error }` body in full
 *  (a route that answers that way wrote a sentence for a person — e.g. POST /gcal/sync's 403 outside the
 *  installed app), else the raw text, capped at 200 characters. */
function errorMessageOf(text: string): string {
    try {
        const body = JSON.parse(text) as { error?: unknown }
        if (typeof body?.error === 'string') return body.error
    } catch {
        /* not JSON — fall through to the raw text */
    }
    return text.slice(0, 500)
}

/** {@link callText}'s answer as parsed JSON, else the raw text. */
export async function call(...request: Parameters<typeof callText>): Promise<unknown> {
    const text = await callText(...request)
    try {
        return JSON.parse(text)
    } catch {
        return text
    }
}

/** Fetch `method base+path` (optional JSON `body`), returning the answer's text. Fails (exit
 *  non-zero) on a non-2xx response, or when the server is unreachable — with `errLabel(base)` if given, else the generic "start one with `bismuth serve`" message.
 *
 *  Attaches `X-Bismuth-Token` (core/src/ownerToken.ts) whenever `base` names a local core
 *  this machine's run registry has a token for (see {@link ownerTokenFor}), else a chat shell's
 *  agent app key (see {@link credentialHeaders}): core answers a request without a credential with
 *  a 401, and the CLI turns a 401 into {@link REFUSED_MESSAGE}.
 *  The token is a per-call, best-effort identity attach; it is never fabricated.
 *
 *  `asAgent` asks as an ai session's channel, so core filters the answer for it. `unfiltered` is asked about an
 *  answer core does not say it filtered, and its words are why that answer is not handed on.
 */
export async function callText(
    base: string,
    method: string,
    path: string,
    body?: unknown,
    errLabel?: UnreachableLabel,
    asAgent?: { channel: VisibilityChannel; unfiltered(): Promise<string | undefined> },
): Promise<string> {
    const url = `${base}${path.startsWith('/') ? '' : '/'}${path}`
    const { headers, agent } = credentialHeaders(base, method)
    // The key opens a few routes only; asking for another would just be refused.
    if (agent && !agentRoute(method, path)) return fail(AGENT_REFUSED_MESSAGE)
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (asAgent) headers['x-bismuth-channel'] = asAgent.channel
    let res: Response
    try {
        res = await send(
            url,
            { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined },
            agent,
        )
    } catch {
        return fail(
            errLabel
                ? errLabel(base)
                : `could not reach a running server at ${base} — start one with \`bismuth serve\` (or pass --api <url>)`,
        )
    }
    const text = await res.text()
    if (res.status === 401) fail(agent ? AGENT_REFUSED_MESSAGE : REFUSED_MESSAGE)
    if (!res.ok)
        fail(`${method} ${path} → ${res.status}: ${errorMessageOf(text)}`)
    if (asAgent && !res.headers.get(FILTERED_HEADER)) {
        const why = await asAgent.unfiltered()
        if (why) fail(why)
    }
    return text
}

/** What {@link tryCall} resolved: the parsed body, a connection failure (`unreachable`), an expired
 *  `timeoutMs` (`timeout`, the server may still be working), or a non-2xx answer from a LIVE core
 *  (`error`: the HTTP status; `message` is the core's own readable text when it sent one). A caller
 *  must not treat `error` as "no server": the core is up and refused, so falling back to doing the
 *  work in-process would bypass it. */
export type TryCallResult =
    | { value: unknown }
    | { unreachable: true }
    | { timeout: true }
    | { error: number; message?: string }

/** Like {@link call} for a best-effort request: never exits the process. The owner token
 *  attaches under the same rules as `call`. A connection error is
 *  `{ unreachable: true }`; a non-2xx answer is `{ error: status }`; an expired `timeoutMs` is `{ timeout: true }`. */
export async function tryCall(
    base: string,
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = 5000,
): Promise<TryCallResult> {
    const { headers, agent } = credentialHeaders(base, method)
    // A route the key does not open answers as no core at all, so the caller falls back to doing
    // the work in-process, as it does in a shell with no key (semantic.ts, docs search).
    if (agent && !agentRoute(method, path)) return { unreachable: true }
    if (body !== undefined) headers['content-type'] = 'application/json'
    try {
        const res = await send(
            `${base}${path.startsWith('/') ? '' : '/'}${path}`,
            {
                method,
                headers,
                body: body !== undefined ? JSON.stringify(body) : undefined,
                timeoutMs,
            },
            agent,
        )
        if (res.status === 401)
            return { error: 401, message: agent ? AGENT_REFUSED_MESSAGE : REFUSED_MESSAGE }
        if (!res.ok) return { error: res.status, message: errorMessageOf(await res.text().catch(() => '')) }
        return { value: await res.json() }
    } catch (e) {
        return (e as { name?: string })?.name === 'TimeoutError' ? { timeout: true } : { unreachable: true }
    }
}

/** The app an agent's sandboxed process may ask, with the key for it: the file an agent that runs whole
 *  inside the sandbox is handed (`BISMUTH_ASK_FILE`, core's agentReach.ts), else a chat shell's own key. */
function askAccess(): { base: string; key: string; proxied: boolean } | undefined {
    const file = process.env.BISMUTH_ASK_FILE
    if (file) {
        try {
            const { api, key } = JSON.parse(readFileSync(file, 'utf8')) as { api?: unknown; key?: unknown }
            if (typeof api === 'string' && typeof key === 'string' && isLoopback(api)) return { base: api, key, proxied: false }
        } catch {
            // no app was there to write it
        }
    }
    const base = process.env.BISMUTH_API?.replace(/\/+$/, '')
    const key = process.env.BISMUTH_AGENT_KEY
    return base && key && isLoopback(base) ? { base, key, proxied: true } : undefined
}

/** Ask the app for what a sandboxed process cannot do itself, an ai turn or a write of a setting, or undefined when it
 *  was handed no way to ask. The answers are {@link tryCall}'s. */
export async function askApp(path: '/ask' | '/find-ai' | '/agent/settings', body: unknown, timeoutMs: number): Promise<TryCallResult | undefined> {
    const at = askAccess()
    if (!at) return undefined
    const init = {
        method: 'POST',
        headers: { [AGENT_KEY_HEADER]: at.key, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        timeoutMs,
    }
    try {
        const res = await send(`${at.base}${path}`, init, at.proxied)
        if (!res.ok) return { error: res.status, message: errorMessageOf(await res.text().catch(() => '')) }
        return { value: await res.json() }
    } catch (e) {
        return (e as { name?: string })?.name === 'TimeoutError' ? { timeout: true } : { unreachable: true }
    }
}
