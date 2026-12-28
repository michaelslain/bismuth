import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import zlib, { gzipSync, brotliCompressSync, constants, deflateSync } from 'node:zlib'
import { AppError } from '../../src/error'
import { fetchImage, fetchPage, fetchPageDeps, MAX_IMAGE_BYTES, MAX_PAGE_BYTES } from '../../src/webClip/fetchPage'
import { SPAWN_TIMEOUT_MS } from '../spawnBudget'

type Handler = (req: Request) => Response | Promise<Response>
const servers: ReturnType<typeof Bun.serve>[] = []
const serve = (fetch: Handler, hostname = '127.0.0.1') => {
    const s = Bun.serve({ port: 0, hostname, fetch })
    servers.push(s)
    return s
}
const html = (body: string, headers: Record<string, string> = {}) =>
    new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })

const realDeps = { ...fetchPageDeps }
beforeEach(() => {
    // Tests let only 127.0.0.1 through, standing in for a public host.
    fetchPageDeps.isPublic = ip => ip === '127.0.0.1'
    fetchPageDeps.resolve = async () => [{ address: '127.0.0.1', family: 4 }]
})
afterEach(() => {
    Object.assign(fetchPageDeps, realDeps)
    while (servers.length) servers.pop()!.stop(true)
})

const code = async (p: Promise<unknown>) => {
    try {
        await p
    } catch (e) {
        expect(e).toBeInstanceOf(AppError)
        return e as AppError
    }
    throw new Error('did not throw')
}

describe('address checks', () => {
    test('only http and https, no credentials, bare host reads as https', async () => {
        expect((await code(fetchPage('ftp://example.com/'))).code).toBe('CLIP_BAD_URL')
        expect((await code(fetchPage('file:///etc/passwd'))).code).toBe('CLIP_BAD_URL')
        expect((await code(fetchPage('http://user:pw@example.com/'))).code).toBe('CLIP_BAD_URL')
        expect((await code(fetchPage('http://'))).code).toBe('CLIP_BAD_URL')
    })

    test('literal private hosts are refused in every spelling, without a request', async () => {
        fetchPageDeps.isPublic = realDeps.isPublic
        for (const u of [
            'http://127.0.0.1:1/',
            'http://2130706433/',
            'http://0x7f.1/',
            'http://[::1]/',
            'http://[::ffff:7f00:1]/',
            'http://169.254.169.254/',
        ])
            expect((await code(fetchPage(u))).code).toBe('CLIP_PRIVATE_ADDRESS')
    })

    test('a name resolving to one public and one private address is refused and the server is never reached', async () => {
        let hits = 0
        const s = serve(() => (hits++, html('x')))
        fetchPageDeps.isPublic = realDeps.isPublic
        fetchPageDeps.resolve = async () => [
            { address: '93.184.216.34', family: 4 },
            { address: '127.0.0.1', family: 4 },
        ]
        const err = await code(fetchPage(`http://mixed.test:${s.port}/`))
        expect(err.code).toBe('CLIP_PRIVATE_ADDRESS')
        expect(hits).toBe(0)
    })

    test('a redirect to a private address is refused and that server is never reached', async () => {
        let hits = 0
        let target: ReturnType<typeof Bun.serve>
        try {
            target = serve(() => (hits++, html('secret')), '::1')
        } catch {
            return // no IPv6 loopback on this machine
        }
        const start = serve(
            () => new Response(null, { status: 302, headers: { location: `http://[::1]:${target.port}/` } }),
        )
        const err = await code(fetchPage(`http://start.test:${start.port}/`))
        expect(err.code).toBe('CLIP_PRIVATE_ADDRESS')
        expect(hits).toBe(0)
    })

    test('a redirect to a private address is refused on every machine', async () => {
        let hits = 0
        const target = serve(() => (hits++, html('secret')))
        const start = serve(
            () => new Response(null, { status: 302, headers: { location: `http://private.test:${target.port}/` } }),
        )
        // Both names resolve to the loopback server; only the second counts as a private address.
        let asked = ''
        fetchPageDeps.resolve = async host => ((asked = host), [{ address: '127.0.0.1', family: 4 }])
        fetchPageDeps.isPublic = ip => ip === '127.0.0.1' && asked !== 'private.test'
        const err = await code(fetchPage(`http://start.test:${start.port}/`))
        expect(err.code).toBe('CLIP_PRIVATE_ADDRESS')
        expect(hits).toBe(0)
    })

    test('the connection uses the address that was checked', async () => {
        let hits = 0
        const s = serve(() => (hits++, html('<p>ok</p>')))
        let lookups = 0
        fetchPageDeps.resolve = async () => (lookups++, [{ address: '127.0.0.1', family: 4 }])
        await fetchPage(`http://moved.test:${s.port}/`)
        expect(lookups).toBe(1)
        expect(hits).toBe(1)
    })
})

describe('redirects', () => {
    test('are followed and the final address is returned', async () => {
        const s = serve(req => {
            const p = new URL(req.url).pathname
            return p === '/a' ? new Response(null, { status: 301, headers: { location: '/b' } }) : html('<p>b</p>')
        })
        const page = await fetchPage(`http://x.test:${s.port}/a`)
        expect(page.html).toBe('<p>b</p>')
        expect(page.url).toBe(`http://x.test:${s.port}/b`)
    })

    test('stop after five', async () => {
        let hits = 0
        const s = serve(() => (hits++, new Response(null, { status: 302, headers: { location: '/again' } })))
        expect((await code(fetchPage(`http://x.test:${s.port}/`))).code).toBe('CLIP_FETCH_FAILED')
        expect(hits).toBe(6)
    })

    test('a redirect to another scheme is refused', async () => {
        const s = serve(() => new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } }))
        expect((await code(fetchPage(`http://x.test:${s.port}/`))).code).toBe('CLIP_BAD_URL')
    })
})

describe('proxy environment', () => {
    test('proxy variables do not route the request', async () => {
        let proxied = 0
        const proxy = serve(() => (proxied++, html('proxy')))
        const s = serve(() => html('direct'))
        // In a child process: Bun keeps a proxy variable set here for the rest of the test worker, even
        // once it is deleted (core/test/noProxyEnv.test.ts).
        const mod = join(import.meta.dir, '..', '..', 'src', 'webClip', 'fetchPage.ts')
        const script = `
            const { fetchPage, fetchPageDeps } = await import(${JSON.stringify(mod)})
            fetchPageDeps.isPublic = () => true
            fetchPageDeps.resolve = async () => [{ address: '127.0.0.1', family: 4 }]
            const viaFetch = await (await fetch('http://x.test:${s.port}/')).text()
            const viaPage = (await fetchPage('http://x.test:${s.port}/')).html
            console.log(JSON.stringify({ viaFetch, viaPage }))
        `
        const { NO_PROXY: _, no_proxy: __, ...env } = process.env
        const url = `http://127.0.0.1:${proxy.port}`
        for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']) env[k] = url
        const proc = Bun.spawn([process.execPath, '-e', script], { env, stdout: 'pipe', stderr: 'pipe' })
        const [out, err] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
        ])
        expect(err).toBe('')
        // The plain fetch shows the variables took effect in the child.
        expect(JSON.parse(out)).toEqual({ viaFetch: 'proxy', viaPage: 'direct' })
        expect(proxied).toBe(1)
    }, SPAWN_TIMEOUT_MS)
})

describe('the response', () => {
    test('decodes gzip, deflate and br', async () => {
        const body = '<p>héllo</p>'
        for (const [enc, pack] of [
            ['gzip', gzipSync],
            ['deflate', deflateSync],
            ['br', brotliCompressSync],
        ] as const) {
            const s = serve(() => html(pack(Buffer.from(body)) as never, { 'content-encoding': enc }))
            expect((await fetchPage(`http://x.test:${s.port}/`)).html).toBe(body)
        }
    })

    test('stops a download past the size limit, including a small gzip that inflates past it', async () => {
        const big = Buffer.alloc(MAX_PAGE_BYTES + 1024, 'a')
        const plain = serve(() => html(big as never))
        expect((await code(fetchPage(`http://x.test:${plain.port}/`))).code).toBe('CLIP_TOO_BIG')
        const bomb = serve(() => html(gzipSync(big) as never, { 'content-encoding': 'gzip' }))
        expect((await code(fetchPage(`http://x.test:${bomb.port}/`))).code).toBe('CLIP_TOO_BIG')
    })

    test('names a non-page type', async () => {
        const s = serve(() => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } }))
        const err = await code(fetchPage(`http://x.test:${s.port}/`))
        expect(err.code).toBe('CLIP_NOT_A_PAGE')
        expect(err.message).toBe('that link is a pdf, not a web page.')
    })

    test('accepts xhtml', async () => {
        const s = serve(() => new Response('<html/>', { headers: { 'content-type': 'application/xhtml+xml' } }))
        expect((await fetchPage(`http://x.test:${s.port}/`)).html).toBe('<html/>')
    })

    test('an error status throws with the status; 401 403 429 say the page may be for people only', async () => {
        for (const [status, hint] of [
            [404, false],
            [500, false],
            [401, true],
            [403, true],
            [429, true],
        ] as const) {
            const s = serve(() => new Response('no', { status, headers: { 'content-type': 'text/html' } }))
            const err = await code(fetchPage(`http://x.test:${s.port}/`))
            expect(err.code).toBe('CLIP_FETCH_FAILED')
            expect(err.message).toContain(String(status))
            expect(err.message.includes('only to a person')).toBe(hint)
        }
    })

    test('charset comes from the header, else the meta tag, else utf-8', async () => {
        const latin = Buffer.from('<p>caf\xe9</p>', 'latin1')
        const a = serve(
            () => new Response(latin as never, { headers: { 'content-type': 'text/html; charset=iso-8859-1' } }),
        )
        expect((await fetchPage(`http://x.test:${a.port}/`)).html).toBe('<p>café</p>')
        const meta = Buffer.from('<meta charset="windows-1252"><p>caf\xe9</p>', 'latin1')
        const b = serve(() => new Response(meta as never, { headers: { 'content-type': 'text/html' } }))
        expect((await fetchPage(`http://x.test:${b.port}/`)).html).toContain('café')
        const c = serve(() => new Response('<p>café</p>', { headers: { 'content-type': 'text/html' } }))
        expect((await fetchPage(`http://x.test:${c.port}/`)).html).toBe('<p>café</p>')
    })

    test('sends no cookie and a browser-like user agent', async () => {
        let seen: Headers | null = null
        const s = serve(req => ((seen = req.headers), html('x')))
        await fetchPage(`http://x.test:${s.port}/`)
        expect(seen!.get('cookie')).toBeNull()
        expect(seen!.get('user-agent')).toMatch(/^Mozilla\/5\.0 /)
    })
})

describe('a refused compressed page', () => {
    test('stops unpacking at once', async () => {
        // About 45 KB on the wire, 64 MB once unpacked.
        const full = 64 * 1024 * 1024
        const bomb = brotliCompressSync(Buffer.alloc(full, 97), {
            params: { [constants.BROTLI_PARAM_QUALITY]: 0, [constants.BROTLI_PARAM_LGWIN]: 24 },
        })
        const s = serve(
            () => new Response(bomb, { headers: { 'content-type': 'text/html', 'content-encoding': 'br' } }),
        )
        // Counts what the decoder unpacks, so the test measures the work itself and not the time it takes.
        let unpacked = 0
        let decoder: zlib.BrotliDecompress | undefined
        const create = zlib.createBrotliDecompress
        const spy = spyOn(zlib, 'createBrotliDecompress').mockImplementation(options => {
            const d = create(options)
            const push = d.push.bind(d)
            d.push = (chunk, encoding) => {
                unpacked += chunk?.length ?? 0
                return push(chunk, encoding)
            }
            return (decoder = d)
        })
        try {
            const err = await code(fetchPage(`http://bomb.test:${s.port}/`))
            expect(err.code).toBe('CLIP_TOO_BIG')
            expect(decoder!.destroyed).toBe(true)
            const atRefusal = unpacked
            expect(atRefusal).toBeGreaterThan(MAX_PAGE_BYTES)
            if (!decoder!.closed) await new Promise(r => decoder!.once('close', r))
            for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r))
            expect(unpacked).toBe(atRefusal)
            expect(unpacked).toBeLessThan(full / 2)
        } finally {
            spy.mockRestore()
        }
    }, SPAWN_TIMEOUT_MS)
})

describe('fetchImage', () => {
    test('reads a picture through a redirect, sending the page as the Referer', async () => {
        let referer = null as string | null
        const s = serve(req => {
            const u = new URL(req.url)
            if (u.pathname === '/old') return Response.redirect(`http://127.0.0.1:${s.port}/pic`, 302)
            referer = req.headers.get('referer')
            return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
        })
        const got = await fetchImage(`http://127.0.0.1:${s.port}/old`, 'https://e.com/post')
        expect([...got.bytes]).toEqual([1, 2, 3])
        expect(got.type).toBe('image/png')
        expect(referer).toBe('https://e.com/post')
    })

    test('refuses an svg, a page and a private address', async () => {
        const s = serve(req =>
            new URL(req.url).pathname === '/svg'
                ? new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })
                : html('<p>x</p>'),
        )
        expect((await code(fetchImage(`http://127.0.0.1:${s.port}/svg`))).code).toBe('CLIP_NOT_AN_IMAGE')
        expect((await code(fetchImage(`http://127.0.0.1:${s.port}/page`))).code).toBe('CLIP_NOT_AN_IMAGE')
        fetchPageDeps.isPublic = realDeps.isPublic
        expect((await code(fetchImage('http://169.254.169.254/x.png'))).code).toBe('CLIP_PRIVATE_ADDRESS')
    })

    test('stops a picture past the size limit', async () => {
        const s = serve(() => new Response(new Uint8Array(MAX_IMAGE_BYTES + 1), { headers: { 'content-type': 'image/jpeg' } }))
        expect((await code(fetchImage(`http://127.0.0.1:${s.port}/big`))).code).toBe('CLIP_TOO_BIG')
    })
})
