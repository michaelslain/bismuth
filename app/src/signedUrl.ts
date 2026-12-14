// Signs an address the browser requests without headers (see core/src/urlSignature.ts): the url
// gains `sig`, the HMAC-SHA256 of its path and query keyed by the owner token. Synchronous, so a
// `src` attribute or a `new WebSocket(...)` can use it directly.
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { SIGNATURE_PARAM, signaturePayload, withoutSignatures } from '../../core/src/urlSignature'

const SIGNED_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])

/** `url` with a `sig` param appended, or `url` unchanged with no token or a non-http(s)/ws(s) url. */
export function signUrl(url: string, token: string | undefined): string {
    if (!token) return url
    let parsed: URL
    try {
        parsed = new URL(url, 'http://localhost')
    } catch {
        return url
    }
    // A relative url is same-origin http(s); an absolute one must be http, https, ws or wss.
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !SIGNED_PROTOCOLS.has(parsed.protocol))
        return url
    const sig = bytesToHex(
        hmac(sha256, utf8ToBytes(token), utf8ToBytes(signaturePayload(parsed))),
    )
    const hash = url.indexOf('#')
    const head = hash === -1 ? url : url.slice(0, hash)
    const tail = hash === -1 ? '' : url.slice(hash)
    return `${head}${head.includes('?') ? '&' : '?'}${SIGNATURE_PARAM}=${sig}${tail}`
}

export { withoutSignatures }
