// core/test/routes/mods.test.ts: the owner-only /mods routes, the network proxy, and the watcher.
import { test, expect, describe } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { readRunRecords } from '../../src/runRegistry'
import { makeVault, tempDir } from '../helpers'
import { openVaultEvents, WATCH_TEST_TIMEOUT_MS } from '../support/vaultEvents'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-mods-run-')

const manifest = (id: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
        id,
        name: `Mod ${id}`,
        description: 'd',
        version: '1.0.0',
        entry: 'main.js',
        permissions: ['network'],
        adds: { commands: [{ id: 'go', label: 'Go' }] },
        ...extra,
    })

const FILES = {
    '.settings': 'mods:\n  alpha: true\n',
    '.mods/alpha/mod.json': manifest('alpha'),
    '.mods/alpha/main.js': 'bismuth.command("go", () => {})',
    '.mods/beta/mod.json': manifest('beta', { permissions: [] }),
    '.mods/beta/main.js': 'x',
    '.mods/bad/mod.json': '{"id":"bad"}',
    'note.md': '# note\n',
}

async function withServer(
    files: Record<string, string>,
    fn: (ctx: {
        base: string
        vault: string
        owner: Record<string, string>
        call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>
    }) => Promise<void>,
) {
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    try {
        const token = readRunRecords().find(r => r.vault === vault)?.token ?? ''
        const base = `http://localhost:${server.port}`
        const owner: Record<string, string> = { 'X-Bismuth-Token': token }
        const call = (method: string, path: string, body?: unknown, headers = owner) =>
            (headers['X-Bismuth-Token'] === token ? ownerFetch : agentFetch)(`${base}${path}`, {
                method,
                headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
                body: body === undefined ? undefined : JSON.stringify(body),
            })
        await fn({ base, vault, owner, call })
    } finally {
        server.stop(true)
    }
}

describe('owner-only', () => {
    test('every route answers 403 off the owner channel and does nothing', async () => {
        await withServer(FILES, async ({ call, vault }) => {
            const chat = { 'X-Bismuth-Channel': 'chat' }
            for (const [m, p, b] of [
                ['GET', '/mods', undefined],
                ['GET', '/mods/file?id=alpha&path=main.js', undefined],
                ['GET', '/mods/note?path=note.md', undefined],
                ['GET', '/mods/notes', undefined],
                ['POST', '/mods/switch', { id: 'beta', on: true }],
                ['POST', '/mods/fault', { id: 'alpha', kind: 'threw', message: 'x', during: 'load' }],
                ['POST', '/mods/fetch', { id: 'alpha', url: 'http://localhost:1/' }],
            ] as const) {
                expect((await call(m, p, b, chat)).status).toBe(403)
                expect((await call(m, p, b, {})).status).toBe(403)
            }
            expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('alpha: true')
        })
    })
})

describe('GET /mods', () => {
    test('lists every mod sorted by id with its state', async () => {
        await withServer(FILES, async ({ call }) => {
            const list = (await (await call('GET', '/mods')).json()) as any[]
            expect(list.map(m => [m.id, m.state])).toEqual([
                ['alpha', 'on'],
                ['bad', 'invalid'],
                ['beta', 'off'],
            ])
        })
    })

    test('GET /mods/file reads a mod file; 400 outside the folder, 404 when missing', async () => {
        await withServer(FILES, async ({ call }) => {
            const ok = await call('GET', '/mods/file?id=alpha&path=main.js')
            expect(ok.status).toBe(200)
            expect(await ok.text()).toContain('bismuth.command')
            expect((await call('GET', '/mods/file?id=alpha&path=../beta/main.js')).status).toBe(400)
            expect((await call('GET', `/mods/file?id=alpha&path=${encodeURIComponent('/etc/passwd')}`)).status).toBe(400)
            expect((await call('GET', '/mods/file?id=alpha&path=nope.js')).status).toBe(404)
        })
    })

    test('nothing under .mods enters the tree or search', async () => {
        await withServer({ ...FILES, '.mods/alpha/README.md': '# findme-in-a-mod\n' }, async ({ call }) => {
            const tree = (await (await call('GET', '/tree')).json()) as { path: string }[]
            expect(tree.some(e => e.path.startsWith('.mods'))).toBe(false)
            const hits = (await (await call('POST', '/search', {
                query: 'findme-in-a-mod',
                opts: { caseSensitive: false, wholeWord: false, regex: false },
            })).json()) as unknown[]
            expect(hits).toEqual([])
        })
    })
})

describe('POST /mods/switch', () => {
    test('turns a mod on and off through .settings', async () => {
        await withServer(FILES, async ({ call, vault }) => {
            const on = await call('POST', '/mods/switch', { id: 'beta', on: true })
            expect(on.status).toBe(200)
            expect(((await on.json()) as any).state).toBe('on')
            expect(readFileSync(join(vault, '.settings'), 'utf8')).toMatch(/beta: true/)
            const off = (await (await call('POST', '/mods/switch', { id: 'beta', on: false })).json()) as any
            expect(off.state).toBe('off')
            expect(readFileSync(join(vault, '.settings'), 'utf8')).toMatch(/beta: false/)
        })
    })

    test('404 for an unknown id; 400 with the problems for an invalid mod', async () => {
        await withServer(FILES, async ({ call }) => {
            expect((await call('POST', '/mods/switch', { id: 'ghost', on: true })).status).toBe(404)
            const res = await call('POST', '/mods/switch', { id: 'bad', on: true })
            expect(res.status).toBe(400)
            const body = (await res.json()) as { error: string; problems: { path: string }[] }
            expect(typeof body.error).toBe('string')
            expect(body.problems.map(p => p.path)).toContain('name')
            expect((await call('POST', '/mods/switch', { id: 'beta' })).status).toBe(400)
        })
    })

    test('turning on clears the fault', async () => {
        await withServer(FILES, async ({ call }) => {
            await call('POST', '/mods/fault', { id: 'alpha', kind: 'hung', message: 'm', during: 'load' })
            expect(((await (await call('GET', '/mods')).json()) as any[])[0].state).toBe('crashed')
            const e = (await (await call('POST', '/mods/switch', { id: 'alpha', on: true })).json()) as any
            expect(e).toMatchObject({ state: 'on', lastFault: null })
        })
    })
})

describe('POST /mods/fault', () => {
    test('records the fault and switches the mod off', async () => {
        await withServer(FILES, async ({ call, vault }) => {
            const res = await call('POST', '/mods/fault', {
                id: 'alpha',
                kind: 'threw',
                message: 'boom',
                during: 'command go',
            })
            const e = (await res.json()) as any
            expect(e.state).toBe('crashed')
            expect(e.enabled).toBe(false)
            expect(e.lastFault).toMatchObject({ kind: 'threw', message: 'boom', during: 'command go' })
            expect(typeof e.lastFault.at).toBe('string')
            expect(readFileSync(join(vault, '.settings'), 'utf8')).toMatch(/alpha: false/)
            expect(JSON.parse(readFileSync(join(vault, '.mods/.faults.json'), 'utf8')).alpha.message).toBe('boom')
        })
    })

    test('400 for a bad body, 404 for an unknown id', async () => {
        await withServer(FILES, async ({ call }) => {
            expect((await call('POST', '/mods/fault', { id: 'alpha', kind: 'oops', message: 'm', during: 'd' })).status).toBe(400)
            expect((await call('POST', '/mods/fault', { id: 'ghost', kind: 'threw', message: 'm', during: 'd' })).status).toBe(404)
        })
    })
})

describe('POST /mods/fetch', () => {
    const refusal = async (res: Response) => [res.status, await res.text()]

    test('refuses a url on this machine, even one that answers, and sends it nothing', async () => {
        let hits = 0
        const up = Bun.serve({ port: 0, fetch: () => (hits++, new Response('reached')) })
        try {
            await withServer(FILES, async ({ call }) => {
                for (const host of ['localhost', '127.0.0.1', '[::1]']) {
                    const res = await call('POST', '/mods/fetch', {
                        id: 'alpha',
                        url: `http://${host}:${up.port}/hi`,
                        method: 'POST',
                        headers: { 'x-mod': 'v1' },
                        body: 'payload',
                    })
                    expect([host, ...(await refusal(res))]).toEqual([host, 403, 'a mod cannot fetch from this machine'])
                }
                expect(hits).toBe(0)
            })
        } finally {
            up.stop(true)
        }
    })

    test('403 when the mod is off or lacks network; 400 for a non-http url', async () => {
        await withServer(FILES, async ({ call }) => {
            const u = 'http://localhost:1/'
            const denied = [403, 'this mod is not allowed to use the network']
            await call('POST', '/mods/switch', { id: 'beta', on: true })
            expect(await refusal(await call('POST', '/mods/fetch', { id: 'beta', url: u }))).toEqual(denied) // no network permission
            await call('POST', '/mods/switch', { id: 'alpha', on: false })
            expect(await refusal(await call('POST', '/mods/fetch', { id: 'alpha', url: u }))).toEqual(denied) // off
            expect(await refusal(await call('POST', '/mods/fetch', { id: 'ghost', url: u }))).toEqual(denied)
            await call('POST', '/mods/switch', { id: 'alpha', on: true })
            for (const bad of ['file:///etc/passwd', 'ftp://x/', 'not a url'])
                expect((await call('POST', '/mods/fetch', { id: 'alpha', url: bad })).status).toBe(400)
            expect((await call('POST', '/mods/fetch', { id: 'alpha' })).status).toBe(400)
        })
    })
})

describe('watch', () => {
    test('a write under .mods reaches the SSE paths without dirtying the graph or tree', async () => {
        const vault = makeVault(FILES)
        const server = createServer({ vault, port: 0 })
        const base = `http://localhost:${server.port}`
        try {
            const events = await openVaultEvents(base, vault)
            const from = await events.quiesce()
            writeFileSync(join(vault, '.mods/alpha/main.js'), 'changed')
            const frame = await events.waitForPath('.mods/alpha/main.js', from)
            expect(frame.dirty).toEqual({ graph: false, tree: false })
            await events.close()
        } finally {
            server.stop(true)
        }
    }, WATCH_TEST_TIMEOUT_MS)
})
