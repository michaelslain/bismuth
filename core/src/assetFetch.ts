/**
 * Downloads a remote asset (an image dragged/pasted as a URL) into memory so the caller can
 * write it into the vault the same way an upload does. The request is the web clip's
 * (webClip/fetchPage.ts): every redirect is checked, only public addresses are reached, and the
 * connection goes to the address that was checked.
 */
import { AppError } from './error'
import { follow, mediaType, type Want } from './webClip/fetchPage'

/** Content-Type -> file extension (no dot), for the common image types a drag/paste can name.
 *  Unknown/unsupported types return null so the caller can fall back to keeping the original
 *  extension (or reject) instead of guessing. */
const EXT_FOR_CONTENT_TYPE: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/bmp': 'bmp',
    'image/tiff': 'tiff',
    'image/avif': 'avif',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
}

/** Maps a (possibly parameterized) content type to a file extension, or null when unknown.
 *  Strips a trailing `; charset=...`/params and lowercases before lookup. */
export function extForContentType(ct: string): string | null {
    const bare = ct.split(';')[0].trim().toLowerCase()
    return EXT_FOR_CONTENT_TYPE[bare] ?? null
}

const invalidUrl = () => new AppError('EINVAL', 'invalid url', 400)

/** A download failure under this module's codes and messages. */
function assetError(err: unknown): AppError {
    const { code, message } = err as AppError
    if (code === 'CLIP_BAD_URL') return invalidUrl()
    if (code === 'CLIP_PRIVATE_ADDRESS') return new AppError('EINVAL', 'blocked address', 400)
    if (code === 'CLIP_TOO_BIG') return new AppError('EINVAL', 'remote asset too large', 413)
    return new AppError('FETCH_FAILED', `fetch failed: ${message}`, 502)
}

/** Downloads `url` into memory. `opts.maxBytes` holds against the declared `Content-Length` and
 *  against the bytes as they arrive. The download has a time limit that covers the body, which
 *  `opts.timeoutMs` can shorten. Returns the bytes and the response's content type, lowercased with
 *  any `; charset=...`/params stripped; anything but `image/*` is refused. */
export async function fetchRemoteAsset(
    url: string,
    opts: { maxBytes: number; timeoutMs?: number },
): Promise<{ bytes: Uint8Array; contentType: string }> {
    // A whole address is required: the download would read a bare host as https.
    let parsed: URL
    try {
        parsed = new URL(url)
    } catch {
        throw invalidUrl()
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw invalidUrl()

    const want: Want = {
        accept: '*/*',
        reads: type => type.startsWith('image/'),
        maxBytes: opts.maxBytes,
        tooBig: 'remote asset too large',
        refuseDeclared: true,
    }
    const limit = opts.timeoutMs === undefined ? undefined : AbortSignal.timeout(opts.timeoutMs)
    const { res } = await follow(parsed.href, want, undefined, limit).catch(err => {
        throw assetError(err)
    })
    const contentType = mediaType(res)
    if (!contentType.startsWith('image/')) throw new AppError('EINVAL', 'not an image', 415)
    return { bytes: res.body, contentType }
}
