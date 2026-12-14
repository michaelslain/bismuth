import { test, expect, describe, beforeAll, afterAll } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join, resolve } from 'node:path'
import { createServer } from '../../src/server'
import { allowedOrigin, credentialOf } from '../../src/server/access'
import { resolveRequestChannel } from '../../src/ownerToken'
import { signaturePayload } from '../../src/urlSignature'
import { freePort } from '../ports'
import { makeVault, tempDir } from '../helpers'
import { ownerFetch, ownerSocketUrl, ownerTokenForPort } from '../support/ownerFetch'

const REPO = resolve(import.meta.dir, '..', '..', '..')
const FOREIGN = 'http://evil.example'
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])

const vault = makeVault({
    'canary.md': '# Canary\noriginal\n',
    'notes/inner.md': '# Inner\n',
})
mkdirSync(join(vault, 'img'), { recursive: true })
writeFileSync(join(vault, 'img', 'a.png'), PNG)
writeFileSync(join(vault, 'img', 'b.png'), PNG)
const memory = tempDir('bismuth-access-mem-')

const server = createServer({ vault, memory, port: 0 })
const base = `http://127.0.0.1:${server.port}`
const token = ownerTokenForPort(server.port!)
afterAll(() => {
    server.stop(true)
})

/** Every non-dot file under the vault with its bytes: what a refused mutation must leave alone. */
function snapshot(dir: string, rel = ''): Record<string, string> {
    const out: Record<string, string> = {}
    for (const name of readdirSync(join(dir, rel))) {
        if (name.startsWith('.')) continue
        const r = rel ? `${rel}/${name}` : name
        if (statSync(join(dir, r)).isDirectory()) Object.assign(out, snapshot(dir, r))
        else out[r] = readFileSync(join(dir, r)).toString('base64')
    }
    return out
}

const BODY = JSON.stringify({
    path: 'canary.md',
    contents: 'changed',
    content: 'changed',
    from: 'canary.md',
    to: 'moved.md',
    name: 'canary.md',
})
const call = (method: string, path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: method === 'GET' ? undefined : BODY,
        redirect: 'manual',
    })

/** Every route core serves plus its three sockets; `GET /gcal/callback` is the one public route. */
const ROUTES = [
    ...(server as unknown as { routeKeys: string[] }).routeKeys.filter(
        k => k !== 'GET /gcal/callback',
    ),
    'GET /terminal?cols=80&rows=24',
    'GET /chat',
    'GET /ui',
]

describe('the gate covers every route and socket', () => {
    beforeAll(async () => {
        // the boot-time settings reconcile has landed once /settings answers
        await ownerFetch(`${base}/settings`)
    })

    test('the table is not empty', () => {
        expect(ROUTES.length).toBeGreaterThan(40)
    })

    test('no token: 401 for every route, and nothing on disk changes', async () => {
        const before = snapshot(vault)
        for (const key of ROUTES) {
            const [method, path] = key.split(' ') as [string, string]
            const res = await call(method, path)
            expect([key, res.status]).toEqual([key, 401])
            expect(await res.text()).toBe('owner token required')
        }
        expect(snapshot(vault)).toEqual(before)
    })

    test('wrong token: 401 for every route, and nothing on disk changes', async () => {
        const before = snapshot(vault)
        for (const key of ROUTES) {
            const [method, path] = key.split(' ') as [string, string]
            const res = await call(method, path, { 'x-bismuth-token': `${token}0` })
            expect([key, res.status]).toEqual([key, 401])
        }
        expect(snapshot(vault)).toEqual(before)
    })

    test('a foreign origin with a valid token: 403 for every route, and nothing on disk changes', async () => {
        const before = snapshot(vault)
        for (const key of ROUTES) {
            const [method, path] = key.split(' ') as [string, string]
            const res = await call(method, path, {
                'x-bismuth-token': token,
                origin: FOREIGN,
            })
            expect([key, res.status]).toEqual([key, 403])
            expect(res.headers.get('access-control-allow-origin')).toBeNull()
        }
        expect(snapshot(vault)).toEqual(before)
    })

    test('Origin: null with a valid token: 403 for every route, and nothing on disk changes', async () => {
        const before = snapshot(vault)
        for (const key of ROUTES) {
            const [method, path] = key.split(' ') as [string, string]
            const res = await call(method, path, {
                'x-bismuth-token': token,
                origin: 'null',
            })
            expect([key, res.status]).toEqual([key, 403])
        }
        expect(snapshot(vault)).toEqual(before)
    })

    test('the same mutation with the token does change the file (so the refusals above guard something)', async () => {
        const res = await call('PUT', '/file', { 'x-bismuth-token': token })
        expect(res.status).toBe(200)
        expect(readFileSync(join(vault, 'canary.md'), 'utf8')).toContain('changed')
    })

    test('GET /gcal/callback is the one public route: it is not asked for a token', async () => {
        const res = await fetch(`${base}/gcal/callback?code=c&state=s`)
        expect(res.status).not.toBe(401)
    })

    test('an unknown path is refused without a token, 404 with one', async () => {
        expect((await fetch(`${base}/no/such/route`)).status).toBe(401)
        expect((await ownerFetch(`${base}/no/such/route`)).status).toBe(404)
    })
})

describe('per-URL signatures', () => {
    const open = (url: string, headers: Record<string, string> = {}) =>
        fetch(url, { headers })

    test('a signed GET /asset is served, with a range and with a 304 revalidation', async () => {
        const url = ownerSocketUrl(`${base}/asset?path=img/a.png`)
        const res = await open(url)
        expect(res.status).toBe(200)
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG)
        const etag = res.headers.get('etag')!
        const ranged = await open(url, { range: 'bytes=0-3' })
        expect(ranged.status).toBe(206)
        const revalidated = await open(url, { 'if-none-match': etag })
        expect(revalidated.status).toBe(304)
    })

    test('a signature for a.png is refused on b.png', async () => {
        const signed = new URL(ownerSocketUrl(`${base}/asset?path=img/a.png`))
        signed.searchParams.set('path', 'img/b.png')
        expect((await open(signed.toString())).status).toBe(401)
    })

    test('a signature for a.png is refused on /file', async () => {
        const signed = new URL(ownerSocketUrl(`${base}/asset?path=img/a.png`))
        signed.pathname = '/file'
        expect((await open(signed.toString())).status).toBe(401)
    })

    test('a signature is refused with an added param', async () => {
        const signed = new URL(ownerSocketUrl(`${base}/asset?path=img/a.png`))
        signed.searchParams.set('extra', '1')
        expect((await open(signed.toString())).status).toBe(401)
    })

    test('a signature does not open a route outside the six header-less requests', async () => {
        const signed = ownerSocketUrl(`${base}/file?path=canary.md`)
        expect((await open(signed)).status).toBe(401)
    })

    test('a signature does not open a POST, even on an allowed path', async () => {
        const signed = ownerSocketUrl(`${base}/asset?path=img/a.png`)
        expect((await fetch(signed, { method: 'POST', body: '{}' })).status).toBe(401)
    })

    test('a signature made with another key is refused', async () => {
        const u = new URL(`${base}/asset?path=img/a.png`)
        u.searchParams.set(
            'sig',
            createHmac('sha256', 'not-the-token').update(signaturePayload(u)).digest('hex'),
        )
        expect((await open(u.toString())).status).toBe(401)
    })

    test('the socket paths and /events and /epub/resource accept a signature', async () => {
        const ctl = new AbortController()
        const events = await fetch(ownerSocketUrl(`${base}/events`), { signal: ctl.signal })
        expect(events.status).toBe(200)
        ctl.abort()
        for (const path of ['/terminal?cols=80&rows=24', '/chat', '/ui']) {
            const res = await open(ownerSocketUrl(`${base}${path}`))
            // past the gate: the upgrade itself fails because this is a plain GET
            expect([path, res.status]).toEqual([path, 400])
        }
        const epub = await open(ownerSocketUrl(`${base}/epub/resource?path=x.epub&href=a`))
        expect(epub.status).not.toBe(401)
    })

    test('a signed request is the owner, and a channel header lowers it', () => {
        const u = new URL(ownerSocketUrl(`${base}/asset?path=img/a.png`))
        const signed = new Request(u)
        expect(credentialOf(signed, u, token)).toBe('signature')
        expect(resolveRequestChannel(signed.headers, token, true)).toBe('owner')
        const lowered = new Headers({ 'x-bismuth-channel': 'daemon' })
        expect(resolveRequestChannel(lowered, token, true)).toBe('daemon')
        expect(resolveRequestChannel(new Headers(), token, false)).toBe('daemon')
    })
})

describe('host and origin', () => {
    /** A raw HTTP/1.1 GET, because fetch will not let a caller name its own Host. */
    function rawGet(path: string, host: string): Promise<string> {
        return new Promise((ok, fail) => {
            const sock = connect(server.port!, '127.0.0.1', () =>
                sock.write(
                    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nX-Bismuth-Token: ${token}\r\nConnection: close\r\n\r\n`,
                ),
            )
            let out = ''
            sock.on('data', d => (out += d))
            sock.on('end', () => ok(out))
            sock.on('error', fail)
        })
    }

    test('a foreign Host is refused even with a valid token', async () => {
        const res = await rawGet('/version', 'evil.example')
        expect(res.split('\r\n')[0]).toContain('403')
        const own = await rawGet('/version', `localhost:${server.port}`)
        expect(own.split('\r\n')[0]).toContain('200')
    })

    test('allowedOrigin: loopback, tauri and no origin pass; everything else is refused', () => {
        for (const ok of [
            null,
            'http://localhost',
            'http://localhost:1420',
            'https://localhost:8443',
            'http://127.0.0.1:4321',
            'http://[::1]:1420',
            'tauri://localhost',
            'http://tauri.localhost',
            'https://tauri.localhost',
        ])
            expect([ok, allowedOrigin(ok)]).toEqual([ok, true])
        for (const bad of [
            'null',
            '',
            'http://evil.example',
            'http://192.168.1.5:1420',
            'http://10.0.0.2',
            'http://localhost.evil.example',
            'http://127.0.0.1.evil.example',
            'https://evil.example:1420',
            'tauri://evil',
            'file://',
        ])
            expect([bad, allowedOrigin(bad)]).toEqual([bad, false])
    })

    test('preflight from an allowed origin passes and echoes it; from a foreign one gets no grant', async () => {
        const allowed = await fetch(`${base}/file`, {
            method: 'OPTIONS',
            headers: { origin: 'http://localhost:1420', 'access-control-request-method': 'GET' },
        })
        expect(allowed.status).toBeLessThan(300)
        expect(allowed.headers.get('access-control-allow-origin')).toBe('http://localhost:1420')
        expect(allowed.headers.get('vary')).toContain('Origin')
        const foreign = await fetch(`${base}/file`, {
            method: 'OPTIONS',
            headers: { origin: FOREIGN, 'access-control-request-method': 'GET' },
        })
        expect(foreign.status).toBe(403)
        expect(foreign.headers.get('access-control-allow-origin')).toBeNull()
        expect(foreign.headers.get('access-control-allow-methods')).toBeNull()
    })

    test('an allowed origin is echoed on a served response and * never appears', async () => {
        const res = await ownerFetch(`${base}/version`, {
            headers: { origin: 'tauri://localhost' },
        })
        expect(res.status).toBe(200)
        expect(res.headers.get('access-control-allow-origin')).toBe('tauri://localhost')
        const none = await ownerFetch(`${base}/version`)
        expect(none.headers.get('access-control-allow-origin')).toBeNull()
        for (const r of [res, none])
            for (const [, v] of r.headers) expect(v).not.toBe('*')
    })

    test('Vary: Origin is on 200, 304, 404 and 401', async () => {
        const url = ownerSocketUrl(`${base}/asset?path=img/a.png`)
        const ok = await fetch(url)
        const notModified = await fetch(url, {
            headers: { 'if-none-match': ok.headers.get('etag')! },
        })
        const missing = await ownerFetch(`${base}/no/such/route`)
        const refused = await fetch(`${base}/version`)
        for (const [status, res] of [
            [200, ok],
            [304, notModified],
            [404, missing],
            [401, refused],
        ] as const) {
            expect([status, res.status]).toEqual([status, status])
            expect([status, res.headers.get('vary')]).toEqual([status, 'Origin'])
        }
    })
})

describe('the standalone entry keeps the token out of what it spawns', () => {
    const SECRET = 'standalone-secret-token-0123456789abcdef'
    const entries: [string, (port: number, v: string, m: string) => string[]][] = [
        [
            'bun core/src/server.ts',
            (port, v, m) => ['bun', join(REPO, 'core/src/server.ts'), '--vault', v, '--memory', m, '--port', String(port)],
        ],
        [
            'bismuth serve',
            (port, v, m) => ['bun', join(REPO, 'cli/src/index.ts'), 'serve', '--vault', v, '--memory', m, '--port', String(port)],
        ],
    ]
    for (const [name, argv] of entries)
        test(`${name}: serves the given token, and a shell it spawns has neither name`, async () => {
            const port = freePort()
            const v = makeVault({ 'a.md': '# a\n' })
            const proc = Bun.spawn(argv(port, v, tempDir('bismuth-access-child-mem-')), {
                env: {
                    ...process.env,
                    BROWSER: 'none',
                    BISMUTH_OWNER_TOKEN: SECRET,
                    VITE_OWNER_TOKEN: SECRET,
                },
                stdout: 'ignore',
                stderr: 'ignore',
            })
            try {
                let up = false
                for (let i = 0; i < 300 && !up; i++) {
                    try {
                        up = (await fetch(`http://127.0.0.1:${port}/version`)).status === 401
                    } catch {
                        await Bun.sleep(100)
                    }
                }
                expect(up).toBe(true)
                const served = await fetch(`http://127.0.0.1:${port}/version`, {
                    headers: { 'x-bismuth-token': SECRET },
                })
                expect(served.status).toBe(200)

                const u = new URL(`ws://127.0.0.1:${port}/terminal?cols=100&rows=24`)
                u.searchParams.set(
                    'sig',
                    createHmac('sha256', SECRET).update(signaturePayload(u)).digest('hex'),
                )
                const out = await new Promise<string>((ok, fail) => {
                    const ws = new WebSocket(u.toString())
                    let buf = ''
                    const dec = new TextDecoder()
                    const timer = setTimeout(() => fail(new Error(`no shell output: ${buf}`)), 30_000)
                    // the shell may not be reading yet when the socket opens: ask until it answers
                    const ask = setInterval(
                        () =>
                            ws.readyState === 1 &&
                            // a leading 0x00 byte marks terminal input
                            ws.send(new TextEncoder().encode('\0echo "T[${BISMUTH_OWNER_TOKEN+set}${VITE_OWNER_TOKEN+set}]E"\n')),
                        1000,
                    )
                    ws.onmessage = e => {
                        buf += typeof e.data === 'string' ? e.data : dec.decode(e.data as ArrayBuffer)
                        if (/T\[(set)*\]E/.test(buf) || buf.includes(SECRET)) {
                            clearTimeout(timer)
                            clearInterval(ask)
                            ws.close(1000)
                            ok(buf)
                        }
                    }
                    ws.onerror = () => fail(new Error('socket error'))
                })
                expect(out).toContain('T[]E')
                expect(out).not.toContain(SECRET)
            } finally {
                proc.kill()
            }
        }, 60_000)
})
