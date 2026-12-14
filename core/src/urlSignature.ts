// What a per-URL signature covers. Pure: no node or bun import, so the browser signs with it too.
//
// A request a browser makes without headers (an `<img>`, an `EventSource`, a `WebSocket`) proves
// itself with a `sig` query param: the lowercase hex HMAC-SHA256 of `signaturePayload(url)`, keyed by
// the owner token. The payload is the decoded path and the decoded query pairs in order, `sig`
// excluded, so a signature opens exactly one address.

export const SIGNATURE_PARAM = 'sig'

export function signaturePayload(url: URL): string {
    return JSON.stringify([
        url.pathname,
        [...url.searchParams].filter(([k]) => k !== SIGNATURE_PARAM),
    ])
}

const SIGNATURE_VALUE = `${SIGNATURE_PARAM}=[0-9a-f]{64}(?![0-9a-f])`
// A signature after another param: it takes the separator before it with it.
const TRAILING_SIGNATURE = new RegExp(`(?:&amp;|&)${SIGNATURE_VALUE}`, 'g')
// A signature right after `?`: it keeps the `?` when more params follow, and takes it otherwise.
const LEADING_SIGNATURE = new RegExp(`\\?${SIGNATURE_VALUE}(&amp;|&)?`, 'g')

/** `text` with every `sig` param a signed url carries taken out, as `&sig=…`, its HTML form
 *  `&amp;sig=…` or a leading `?sig=…`; the url stays valid when more params follow. A signed url is
 *  for the element showing it now; markup that is saved, shared or logged goes through this. */
export function withoutSignatures(text: string): string {
    return text
        .replace(TRAILING_SIGNATURE, '')
        .replace(LEADING_SIGNATURE, (_m, sep?: string) => (sep ? '?' : ''))
}
