// Makes a saved HTML export carry its images. The rendered document shows each vault image through
// a signed `/asset` address, which only the running core answers; a saved file holds the image
// itself as a `data:` address instead. Pure: the fetch is passed in.
import { withoutSignatures } from '../signedUrl'

/** What one fetch of an address returns, or null when it failed. */
export type FetchedAsset = { contentType: string; bytes: Uint8Array } | null

export type FetchAsset = (url: string) => Promise<FetchedAsset>

const IMG_SRC = /(<img\b[^>]*?\bsrc=)(["'])(.*?)\2/gis
const ASSET_ADDRESS = /\/asset\?[^"']*\bsig=[0-9a-f]{64}/

const unescapeAttr = (s: string) => s.replace(/&amp;/g, '&')

function toBase64(bytes: Uint8Array): string {
    let out = ''
    for (let i = 0; i < bytes.length; i += 0x8000)
        out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(out)
}

/** `html` with each signed `/asset` image address replaced by a `data:` address holding the image.
 *  An address is fetched once however often it appears. A failed fetch or conversion, or one that
 *  takes over 30 seconds, leaves the address without its signature; a response that is not an image leaves it untouched. */
export async function inlineSignedImages(
    html: string,
    fetchAsset: FetchAsset,
): Promise<string> {
    const addresses = new Set<string>()
    for (const m of html.matchAll(IMG_SRC)) {
        const url = unescapeAttr(m[3])
        if (ASSET_ADDRESS.test(url)) addresses.add(url)
    }
    const replaced = new Map<string, string>()
    await Promise.all(
        [...addresses].map(async url => {
            try {
                const got = await fetchAsset(url)
                if (!got) replaced.set(url, withoutSignatures(url))
                else if (got.contentType.toLowerCase().startsWith('image/'))
                    replaced.set(
                        url,
                        `data:${got.contentType.split(';')[0].trim()};base64,${toBase64(got.bytes)}`,
                    )
            } catch {
                replaced.set(url, withoutSignatures(url))
            }
        }),
    )
    return html.replace(IMG_SRC, (whole, head: string, q: string, src: string) => {
        const next = replaced.get(unescapeAttr(src))
        return next === undefined ? whole : `${head}${q}${next}${q}`
    })
}

/** `fetch`, shaped as a `FetchAsset`: the address is already signed, so no header is sent. */
export const fetchAssetOverHttp: FetchAsset = async url => {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) })
    if (!r.ok) return null
    return {
        contentType: r.headers.get('content-type') ?? '',
        bytes: new Uint8Array(await r.arrayBuffer()),
    }
}
