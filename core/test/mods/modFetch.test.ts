import { describe, expect, test } from 'bun:test'
import { makeVault } from '../helpers'
import { createServer } from '../../src/server'
import { ownerTokenForPort } from '../support/ownerFetch'
import { networkInterfaces } from 'node:os'
import { isLocalAddress, modFetch, MOD_FETCH_HEADER, MOD_FETCH_MAX_BYTES } from '../../src/mods/modFetch'

const vault = () =>
    makeVault({
        '.settings': 'mods:\n  net: true\n',
        '.mods/net/mod.json': JSON.stringify({
            id: 'net',
            name: 'Net',
            description: 'd',
            version: '1.0.0',
            entry: 'main.js',
            permissions: ['network'],
            adds: { commands: [{ id: 'go', label: 'Go' }] },
        }),
        '.mods/net/main.js': 'x',
    })

const CORE = 4321
const status = (p: Promise<unknown>) => p.then(() => 0, (e: { statusCode?: number }) => e.statusCode)

describe('modFetch', () => {
    test('refuses this machine on every spelling and port', async () => {
        const v = vault()
        const lan = Object.values(networkInterfaces())
            .flat()
            .find(i => i && !i.internal && i.family === 'IPv4')?.address
        for (const u of [
            `http://127.0.0.1:${CORE}/file?path=x.md`,
            'http://localhost:1420/src/api.ts',
            `http://app.localhost:${CORE}/`,
            `http://[::1]:${CORE}/`,
            `http://0.0.0.0:${CORE}/`,
            `http://127.5.5.5:${CORE}/`,
            `http://[::ffff:0.0.0.0]:${CORE}/`,
            `http://[::ffff:127.0.0.1]:${CORE}/`,
            `http://2130706433:${CORE}/`,
            'http://169.254.169.254/latest/meta-data/',
            `http://[fe80::1]:${CORE}/`,
            ...(lan ? [`http://${lan}:${CORE}/`] : []),
        ])
            expect([u, await status(modFetch(v, { id: 'net', url: u }))]).toEqual([u, 403])
    })

    test('classifies local addresses', () => {
        for (const a of ['127.0.0.1', '0.0.0.0', '::1', '::', '::ffff:7f00:1', '::ffff:0:0', 'fe80::1', '169.254.1.1'])
            expect([a, isLocalAddress(a)]).toEqual([a, true])
        for (const a of ['8.8.8.8', '2606:4700::1111', '192.168.1.10', '::ffff:8.8.8.8'])
            expect([a, isLocalAddress(a)]).toEqual([a, false])
    })

    test('passes method, headers and body through, and returns status, headers and text', async () => {
        const v = vault()
        const up = Bun.serve({
            port: 0,
            async fetch(req) {
                const body = await req.text()
                return new Response(`${req.method} ${new URL(req.url).pathname} ${req.headers.get('x-mod') ?? ''} ${body}`, {
                    status: 201,
                    headers: { 'x-up': 'yes' },
                })
            },
        })
        try {
            const r = await modFetch(
                v,
                { id: 'net', url: `http://localhost:${up.port}/hi`, method: 'POST', headers: { 'x-mod': 'v1' }, body: 'payload' },
                { allowLoopbackPorts: [up.port!] },
            )
            expect(r.status).toBe(201)
            expect(r.headers['x-up']).toBe('yes')
            expect(r.text).toBe('POST /hi v1 payload')
        } finally {
            up.stop(true)
        }
    })

    test('refuses a redirect that lands on this machine', async () => {
        const v = vault()
        const up = Bun.serve({
            port: 0,
            fetch: () => new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${CORE}/x` } }),
        })
        try {
            expect(
                await status(modFetch(v, { id: 'net', url: `http://localhost:${up.port}/` }, { allowLoopbackPorts: [up.port!] })),
            ).toBe(403)
        } finally {
            up.stop(true)
        }
    })

    test('marks every request, and the mod cannot drop the mark', async () => {
        const v = vault()
        let seen = null as string | null
        const up = Bun.serve({ port: 0, fetch: req => ((seen = req.headers.get(MOD_FETCH_HEADER)), new Response('ok')) })
        try {
            await modFetch(
                v,
                { id: 'net', url: `http://localhost:${up.port}/`, headers: { 'X-Bismuth-Mod-Fetch': '' } },
                { allowLoopbackPorts: [up.port!] },
            )
            expect(seen).toBe('1')
        } finally {
            up.stop(true)
        }
    })

    test('a core reached by any address answers a mod 403', async () => {
        const v = vault()
        const core = createServer({ vault: v, port: 0 })
        try {
            const r = await modFetch(
                v,
                {
                    id: 'net',
                    url: `http://localhost:${core.port}/file?path=a.md`,
                    method: 'PUT',
                    body: 'x',
                    // a valid token, so the core's own refusal of a mod is what answers
                    headers: { 'X-Bismuth-Token': ownerTokenForPort(core.port!) },
                },
                { allowLoopbackPorts: [core.port!] },
            )
            expect(r.status).toBe(403)
        } finally {
            core.stop(true)
        }
    })

    test('follows an allowed redirect', async () => {
        const v = vault()
        const up = Bun.serve({
            port: 0,
            fetch: req =>
                new URL(req.url).pathname === '/a'
                    ? new Response(null, { status: 302, headers: { location: '/b' } })
                    : new Response('landed'),
        })
        try {
            const r = await modFetch(v, { id: 'net', url: `http://localhost:${up.port}/a` }, { allowLoopbackPorts: [up.port!] })
            expect(r.text).toBe('landed')
        } finally {
            up.stop(true)
        }
    })

    test('504 when the request outlives the timeout', async () => {
        const v = vault()
        const up = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) })
        try {
            expect(
                await status(modFetch(v, { id: 'net', url: `http://localhost:${up.port}/` }, { allowLoopbackPorts: [up.port!], timeoutMs: 200 })),
            ).toBe(504)
        } finally {
            up.stop(true)
        }
    })

    test('502 when the body passes 5 MB', async () => {
        const v = vault()
        const up = Bun.serve({ port: 0, fetch: () => new Response('x'.repeat(MOD_FETCH_MAX_BYTES + 10)) })
        try {
            expect(await status(modFetch(v, { id: 'net', url: `http://localhost:${up.port}/` }, { allowLoopbackPorts: [up.port!] }))).toBe(502)
        } finally {
            up.stop(true)
        }
    })

    test('400 for a non-string method and non-string headers', async () => {
        const v = vault()
        const u = 'http://localhost:1/'
        expect(await status(modFetch(v, { id: 'net', url: u, method: 5 as never }))).toBe(400)
        expect(await status(modFetch(v, { id: 'net', url: u, headers: { a: 1 } as never }))).toBe(400)
        expect(await status(modFetch(v, { id: 'net', url: u, headers: ['a'] as never }))).toBe(400)
    })

    test('connects to the address it checked: one lookup, no second answer', async () => {
        const v = vault()
        let lookups = 0
        const up = Bun.serve({ port: 0, fetch: () => new Response('pinned') })
        try {
            const r = await modFetch(
                v,
                { id: 'net', url: `http://rebind.invalid:${up.port}/` },
                {
                    allowLoopbackPorts: [up.port!],
                    resolve: async () => [{ address: ++lookups === 1 ? '127.0.0.1' : '93.184.216.34', family: 4 }],
                },
            )
            expect([r.text, lookups]).toEqual(['pinned', 1])
        } finally {
            up.stop(true)
        }
    })

    test('refuses a name when any of its addresses is this machine, redirects included', async () => {
        const v = vault()
        let hits = 0
        const up = Bun.serve({
            port: 0,
            fetch: req => {
                hits++
                return new URL(req.url).pathname === '/go'
                    ? new Response(null, { status: 302, headers: { location: 'http://inner.invalid:4321/x' } })
                    : new Response('reached')
            },
        })
        const opts = {
            allowLoopbackPorts: [up.port!],
            resolve: async (host: string) =>
                host === 'mixed.invalid'
                    ? [{ address: '93.184.216.34', family: 4 }, { address: '::1', family: 6 }]
                    : [{ address: '127.0.0.1', family: 4 }],
        }
        try {
            expect(await status(modFetch(v, { id: 'net', url: `http://mixed.invalid:${up.port}/` }, opts))).toBe(403)
            expect(hits).toBe(0)
            expect(await status(modFetch(v, { id: 'net', url: `http://outer.invalid:${up.port}/go` }, opts))).toBe(403)
            expect(hits).toBe(1)
        } finally {
            up.stop(true)
        }
    })

    test('decompresses a compressed answer', async () => {
        const v = vault()
        const up = Bun.serve({
            port: 0,
            fetch: () => new Response(Bun.gzipSync('unzipped'), { headers: { 'content-encoding': 'gzip' } }),
        })
        try {
            const r = await modFetch(v, { id: 'net', url: `http://localhost:${up.port}/` }, { allowLoopbackPorts: [up.port!] })
            expect(r.text).toBe('unzipped')
        } finally {
            up.stop(true)
        }
    })
})
