// core/src/server/access.ts
// The one gate in front of every HTTP request and websocket upgrade. It is default-deny: a request
// is served only when it carries a valid credential, each derived from this boot's owner token
// (ownerToken.ts):
//
//   1. the `X-Bismuth-Token` header, for everything that can send headers;
//   2. a `sig` query param (urlSignature.ts), for the requests a browser makes without headers:
//      GET /asset, GET /epub/resource, GET /events and the /terminal, /chat and /ui upgrades. The
//      signature covers one address, so a page that reads its own URL opens nothing else;
//   3. the agent app key (`X-Bismuth-Agent-Key`, ownerToken.ts's `agentAppKey`), handed to a chat's
//      sandboxed shell, which cannot read the owner token. It is served only on AGENT_ROUTES, and
//      the request is the `chat` channel whatever it asks for. The ask key (`agentAskKey`), sent in
//      the same header by an agent that runs whole inside the sandbox, is served only on ASK_ROUTES
//      and AGENT_SETTINGS_ROUTES.
//   4. the key of an agent's shell (shellKey.ts), in the header of the token. It is served on every
//      route, as the person on those its CLI needs and as an agent on any other.
//
// `OPTIONS` preflight and `GET /gcal/callback` (Google redirects the browser there; it carries its
// own state) need no credential. A request whose `Origin` is outside the allow-list, or whose `Host`
// is not a loopback name, is refused 403 with or without a credential.
import { createHmac } from 'node:crypto'
import { AGENT_KEY_HEADER, AGENT_ROUTES, AGENT_SETTINGS_ROUTES, agentAppKey, agentAskKey, ASK_ROUTES, tokenMatches } from '../ownerToken'
import { error, withCors } from '../routes/context'
import { shellKey } from '../shellKey'
import { SIGNATURE_PARAM, signaturePayload } from '../urlSignature'

/** `http(s)://localhost|127.0.0.1|[::1]` on any port, the Tauri webview's origins. */
const ORIGIN_ALLOWED =
    /^(https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/

/** A `Host` header naming this machine's loopback, with or without a port. */
const HOST_ALLOWED = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i

/** The requests a browser makes without headers, which prove themselves with a signature. */
const SIGNED_PATHS = new Set([
    '/asset',
    '/epub/resource',
    '/events',
    '/terminal',
    '/chat',
    '/ui',
])

/** True for no `Origin` header (`null` here) or an origin in the allow-list. The header value
 *  `null` (an opaque origin, such as a sandboxed iframe) is refused. */
export function allowedOrigin(origin: string | null): boolean {
    return origin === null || ORIGIN_ALLOWED.test(origin)
}

/** Which credential a request carries, or undefined. A signature counts only on a GET of one of
 *  the six header-less requests, for that exact url; an agent's key only on the routes it opens. */
export function credentialOf(
    req: Request,
    url: URL,
    token: string,
): 'token' | 'shell' | 'signature' | 'agent' | undefined {
    if (!token) return undefined
    const presented = req.headers.get('x-bismuth-token')
    if (tokenMatches(presented, token)) return 'token'
    if (tokenMatches(presented, shellKey(token))) return 'shell'
    const agentKey = req.headers.get(AGENT_KEY_HEADER)
    if (agentKey !== null) {
        const route = `${req.method} ${url.pathname}`
        return (AGENT_ROUTES.has(route) && tokenMatches(agentKey, agentAppKey(token))) ||
            ((ASK_ROUTES.has(route) || AGENT_SETTINGS_ROUTES.has(route)) && tokenMatches(agentKey, agentAskKey(token)))
            ? 'agent'
            : undefined
    }
    if (req.method !== 'GET' || !SIGNED_PATHS.has(url.pathname)) return undefined
    const sig = url.searchParams.get(SIGNATURE_PARAM)
    if (!sig) return undefined
    const expected = createHmac('sha256', token)
        .update(signaturePayload(url))
        .digest('hex')
    return tokenMatches(sig, expected) ? 'signature' : undefined
}

/** The refusal for a request that may not be served, or undefined when it may. A 401 is a missing
 *  or wrong credential; a 403 is a foreign host or origin. */
export function refuseAccess(
    req: Request,
    url: URL,
    token: string,
): Response | undefined {
    if (!HOST_ALLOWED.test(req.headers.get('host') ?? url.host))
        return withCors(error('forbidden host', 403), req)
    if (!allowedOrigin(req.headers.get('origin')))
        return withCors(error('forbidden origin', 403), req)
    if (req.method === 'OPTIONS') return undefined
    if (req.method === 'GET' && url.pathname === '/gcal/callback') return undefined
    if (!credentialOf(req, url, token))
        return withCors(error('owner token required', 401), req)
    return undefined
}
