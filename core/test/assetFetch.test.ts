import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { fetchRemoteAsset, extForContentType } from '../src/assetFetch'
import { AppError } from '../src/error'
import { fetchPageDeps } from '../src/webClip/fetchPage'
import { isPublicAddress } from '../src/webClip/publicAddress'

const servers: ReturnType<typeof Bun.serve>[] = []
const raw: Server[] = []
const serve = (fetch: (req: Request) => Response) => {
    const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch })
    servers.push(s)
    return s
}
/** A server that writes `head` and `body` as they are, then hangs up or stays silent. */
const serveRaw = async (head: string[], body: string, then: 'close' | 'stall') => {
    const s = createServer(socket => {
        socket.on('error', () => {})
        socket.once('data', () => {
            const reply = `HTTP/1.1 200 OK\r\n${head.join('\r\n')}\r\n\r\n${body}`
            if (then === 'close') socket.end(reply)
            else socket.write(reply)
        })
    })
    raw.push(s)
    await new Promise<void>(done => s.listen(0, '127.0.0.1', done))
    return (s.address() as AddressInfo).port
}
const image = (bytes: number[], type = 'image/png') =>
    new Response(new Uint8Array(bytes), { headers: { 'content-type': type } })
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })

const realDeps = { ...fetchPageDeps }
beforeEach(() => {
    // Tests let only 127.0.0.1 through, standing in for a public host.
    fetchPageDeps.isPublic = ip => ip === '127.0.0.1'
    fetchPageDeps.resolve = async () => [{ address: '127.0.0.1', family: 4 }]
})
afterEach(() => {
    Object.assign(fetchPageDeps, realDeps)
    while (servers.length) servers.pop()!.stop(true)
    while (raw.length) raw.pop()!.close()
})

const get = (port: number | undefined, path = 'x.png', maxBytes = 1000, timeoutMs = 4000) =>
    fetchRemoteAsset(`http://public.test:${port}/${path}`, { maxBytes, timeoutMs })

const refusal = async (p: Promise<unknown>) => {
    try {
        await p
    } catch (e) {
        expect(e).toBeInstanceOf(AppError)
        const { code, message, statusCode: status } = e as AppError
        return { code, message, status }
    }
    throw new Error('did not throw')
}
const BLOCKED = { code: 'EINVAL', message: 'blocked address', status: 400 }
const TOO_LARGE = { code: 'EINVAL', message: 'remote asset too large', status: 413 }

/** Addresses that are not on the public internet. */
const NOT_PUBLIC = [
    '127.0.0.1',
    '10.0.0.5',
    '169.254.169.254',
    '192.168.1.1',
    '224.0.0.1',
    '198.18.0.1',
    '::',
    '::1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
]

describe('fetchRemoteAsset', () => {
    test.each(['file:///etc/passwd', 'javascript:alert(1)', 'not a url', 'example.com/x.png'])(
        'refuses %s as a url',
        async url => {
            const got = await refusal(fetchRemoteAsset(url, { maxBytes: 1000 }))
            expect(got).toEqual({ code: 'EINVAL', message: 'invalid url', status: 400 })
        },
    )

    test.each(NOT_PUBLIC)('refuses the address %s written in the url', async ip => {
        fetchPageDeps.isPublic = realDeps.isPublic
        const host = ip.includes(':') ? `[${ip}]` : ip
        const got = await refusal(fetchRemoteAsset(`http://${host}:1/x.png`, { maxBytes: 1000, timeoutMs: 2000 }))
        expect(got).toEqual(BLOCKED)
    })

    test.each(NOT_PUBLIC)('refuses a name that resolves to %s', async ip => {
        fetchPageDeps.isPublic = realDeps.isPublic
        fetchPageDeps.resolve = async () => [{ address: ip, family: ip.includes(':') ? 6 : 4 }]
        expect(await refusal(get(1))).toEqual(BLOCKED)
    })

    test('refuses a name with one public and one private address without reaching the server', async () => {
        let hits = 0
        const s = serve(() => (hits++, image([1])))
        fetchPageDeps.resolve = async () => [
            { address: '127.0.0.1', family: 4 },
            { address: '10.0.0.1', family: 4 },
        ]
        expect(await refusal(get(s.port))).toEqual(BLOCKED)
        expect(hits).toBe(0)
    })

    test('looks a name up once and connects to the address it checked', async () => {
        const s = serve(() => image([7]))
        let lookups = 0
        fetchPageDeps.resolve = async () => [{ address: lookups++ === 0 ? '127.0.0.1' : '10.0.0.1', family: 4 }]
        expect([...(await get(s.port)).bytes]).toEqual([7])
        expect(lookups).toBe(1)
    })

    test('follows a redirect to another public host', async () => {
        const s = serve(req =>
            new URL(req.url).pathname === '/a' ? redirect(`http://cdn.test:${s.port}/b`) : image([9, 8, 7]),
        )
        expect([...(await get(s.port, 'a')).bytes]).toEqual([9, 8, 7])
    })

    test('refuses a redirect to a private address', async () => {
        const s = serve(() => redirect('http://10.0.0.1/internal'))
        expect(await refusal(get(s.port))).toEqual(BLOCKED)
    })

    test('refuses a redirect to another scheme', async () => {
        const s = serve(() => redirect('file:///etc/passwd'))
        expect((await refusal(get(s.port))).message).toBe('invalid url')
    })

    test('refuses a non-2xx response', async () => {
        const s = serve(() => new Response('nope', { status: 404 }))
        const got = await refusal(get(s.port))
        expect([got.code, got.status]).toEqual(['FETCH_FAILED', 502])
        expect(got.message).toStartWith('fetch failed: ')
        expect(got.message).toContain('404')
    })

    test('stops a body past the cap as it arrives, with no declared length', async () => {
        // The stream stays open, so only the running count can end the download.
        const s = serve(
            () =>
                new Response(new ReadableStream({ start: c => c.enqueue(new Uint8Array(500).fill(1)) }), {
                    headers: { 'content-type': 'image/png' },
                }),
        )
        expect(await refusal(get(s.port, 'x.png', 100))).toEqual(TOO_LARGE)
    })

    test('refuses a declared length past the cap before the body', async () => {
        const port = await serveRaw(['Content-Type: image/png', 'Content-Length: 100000'], 'abc', 'stall')
        expect(await refusal(get(port))).toEqual(TOO_LARGE)
    })

    test('the time limit covers a body that stops arriving', async () => {
        const port = await serveRaw(['Content-Type: image/png', 'Content-Length: 100'], 'abc', 'stall')
        const got = await refusal(get(port, 'x.png', 1000, 300))
        expect(got.code).toBe('FETCH_FAILED')
    })

    test('refuses a body cut off short of its declared length', async () => {
        const port = await serveRaw(['Content-Type: image/png', 'Content-Length: 100'], 'abc', 'close')
        expect((await refusal(get(port))).code).toBe('FETCH_FAILED')
    })

    test('returns bytes + normalized content type on success', async () => {
        const s = serve(() => image([1, 2, 3, 4, 5], 'IMAGE/PNG; charset=binary'))
        const result = await get(s.port)
        expect(result.contentType).toBe('image/png')
        expect([...result.bytes]).toEqual([1, 2, 3, 4, 5])
    })

    test.each([
        ['image/svg+xml', 'svg'],
        ['image/heic', 'heic'],
        ['image/tiff', 'tiff'],
        ['image/x-icon', 'ico'],
        ['image/vnd.microsoft.icon', 'ico'],
    ])('downloads %s', async (type, ext) => {
        const s = serve(() => image([1, 2], type))
        const result = await get(s.port)
        expect([...result.bytes]).toEqual([1, 2])
        expect(extForContentType(result.contentType)).toBe(ext)
    })

    test('refuses a non-image content type', async () => {
        const s = serve(() => image([1, 2, 3], 'application/octet-stream'))
        const got = await refusal(get(s.port))
        expect(got).toEqual({ code: 'EINVAL', message: 'not an image', status: 415 })
    })
})

describe('extForContentType', () => {
    test('maps a known image content type', () => {
        expect(extForContentType('image/jpeg')).toBe('jpg')
    })

    test('strips params before matching', () => {
        expect(extForContentType('image/png; charset=binary')).toBe('png')
    })

    test('is case-insensitive', () => {
        expect(extForContentType('IMAGE/GIF')).toBe('gif')
    })

    test('returns null for an unknown content type', () => {
        expect(extForContentType('application/octet-stream')).toBeNull()
    })
})

describe('isPublicAddress', () => {
    test.each([
        ...NOT_PUBLIC.map(ip => [ip, false] as const),
        ['127.255.255.255', false],
        ['10.0.0.1', false],
        ['172.16.0.1', false],
        ['172.31.255.255', false],
        ['172.15.255.255', true],
        ['172.32.0.1', true],
        ['100.64.0.1', false],
        ['100.127.255.255', false],
        ['100.63.255.255', true],
        ['0.0.0.0', false],
        ['8.8.8.8', true],
        ['93.184.216.34', true],
        ['fe80::1', false],
        ['fc00::1', false],
        ['fd12:3456:789a::1', false],
        ['::ffff:127.0.0.1', false],
        ['::ffff:8.8.8.8', true],
        ['2001:4860:4860::8888', true],
    ] as const)('isPublicAddress(%s) === %s', (ip, expected) => {
        expect(isPublicAddress(ip)).toBe(expected)
    })
})
