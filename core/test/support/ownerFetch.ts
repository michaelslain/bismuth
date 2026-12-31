// core/test/support/ownerFetch.ts
// How a test calls a real core the way its clients do: with the owner token, which the core writes
// into its run record (runRegistry.ts) under BISMUTH_RUN_DIR (the preload points that at a private
// temp dir, so this never reads the real registry). The token is looked up per call, never cached:
// a later core can reuse a port.
//
//   ownerFetch(url, init?)                 fetch + the token of the core on that port
//   agentFetch(url, init?, channel)        the same, lowered to the `chat` or `daemon` channel
//   ownerSocketUrl(url)                    a ws(s) url carrying a per-URL signature, for sockets and
//                                          header-less loads (the signature formula is frozen:
//                                          core/src/urlSignature.ts)
//
// A token or channel already present in `init.headers` is left alone, so a test of a wrong token
// still sends it.
import { createHmac } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { runRegistryDir } from '../../src/runRegistry'

type Rec = {
    port?: number
    token?: string
    others?: { port?: number; token?: string }[]
}

/** The owner token of the core listening on `port`, from the run registry this run uses. A stopped
 *  core leaves its record behind while the test process lives, and a later one can get its port, so
 *  of the records naming the port the one written last wins. */
export function ownerTokenForPort(port: number): string {
    const dir = runRegistryDir()
    let names: string[] = []
    try {
        names = readdirSync(dir).filter(n => n.endsWith('.json'))
    } catch {
        /* no registry yet: reported below */
    }
    let newest: { token: string; at: bigint } | undefined
    for (const n of names) {
        let rec: Rec
        let at: bigint
        try {
            rec = JSON.parse(readFileSync(join(dir, n), 'utf8')) as Rec
            at = statSync(join(dir, n), { bigint: true }).mtimeNs
        } catch {
            continue
        }
        const token = [rec, ...(rec.others ?? [])].find(r => r.port === port && r.token)?.token
        if (token && (!newest || at > newest.at)) newest = { token, at }
    }
    if (newest) return newest.token
    throw new Error(`no core on port ${port} has a token in ${dir}`)
}

function portOf(url: URL): number {
    if (url.port) return Number(url.port)
    return url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80
}

const asUrl = (input: string | URL | Request): URL =>
    new URL(typeof input === 'string' || input instanceof URL ? input : input.url)

export function ownerFetch(
    input: string | URL | Request,
    init?: RequestInit,
): Promise<Response> {
    const headers = new Headers(init?.headers)
    if (!headers.has('x-bismuth-token'))
        headers.set('x-bismuth-token', ownerTokenForPort(portOf(asUrl(input))))
    return fetch(input, { ...init, headers })
}

export function agentFetch(
    input: string | URL | Request,
    init?: RequestInit,
    channel: 'chat' | 'daemon' = 'daemon',
): Promise<Response> {
    const headers = new Headers(init?.headers)
    if (!headers.has('x-bismuth-channel')) headers.set('x-bismuth-channel', channel)
    return ownerFetch(input, { ...init, headers })
}

/** `url` with `sig` appended: lowercase hex HMAC-SHA256, key the owner token, message
 *  `JSON.stringify([pathname, decoded query pairs other than sig])`. */
export function ownerSocketUrl(url: string | URL): string {
    const u = new URL(url)
    const payload = JSON.stringify([
        u.pathname,
        [...u.searchParams].filter(([k]) => k !== 'sig'),
    ])
    const sig = createHmac('sha256', ownerTokenForPort(portOf(u)))
        .update(payload)
        .digest('hex')
    u.searchParams.set('sig', sig)
    return u.toString()
}
