import { afterEach, describe, expect, test } from 'bun:test'
import { createServer } from '../../src/server'
import { makeVault } from '../helpers'

const TOKEN = 'voice-test-token'
const PCM = new Uint8Array(6400).map((_, i) => i % 200)

type Served = { base: string; vault: string; stop: () => void }
const live: Served[] = []
function serve(files: Record<string, string> = {}): Served {
    const prev = process.env.BISMUTH_OWNER_TOKEN
    process.env.BISMUTH_OWNER_TOKEN = TOKEN
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    if (prev === undefined) delete process.env.BISMUTH_OWNER_TOKEN
    else process.env.BISMUTH_OWNER_TOKEN = prev
    const s = { base: `http://localhost:${server.port}`, vault, stop: () => server.stop(true) }
    live.push(s)
    return s
}
afterEach(() => {
    for (const s of live.splice(0)) s.stop()
})

const owner = { 'X-Bismuth-Token': TOKEN }
const call = (s: Served, method: string, path: string, init: RequestInit = {}, headers: Record<string, string> = owner) =>
    fetch(`${s.base}${path}`, { method, ...init, headers: { ...headers, ...(init.headers as object) } })

const ROUTES: [string, string, RequestInit | undefined][] = [
    ['POST', '/voice/hear', { body: PCM }],
    ['GET', '/voice/speech', undefined],
]

describe('owner channel only', () => {
    for (const [method, path, init] of ROUTES)
        test(`${method} ${path} refuses a request without the owner token`, async () => {
            const s = serve()
            // an agent channel is refused by the route, a missing or wrong token at the gate
            expect((await call(s, method, path, init, { ...owner, 'X-Bismuth-Channel': 'chat' })).status).toBe(403)
            expect((await call(s, method, path, init, { ...owner, 'X-Bismuth-Channel': 'daemon' })).status).toBe(403)
            expect((await call(s, method, path, init, {})).status).toBe(401)
            expect((await call(s, method, path, init, { 'X-Bismuth-Token': 'wrong' })).status).toBe(401)
        })
})

describe('hearing one phrase', () => {
    test('says plainly when this computer cannot, and refuses what is not a phrase', async () => {
        const s = serve()
        expect(await (await call(s, 'GET', '/voice/speech')).json()).toEqual({
            ok: false,
            reason: "speech to text isn't available on this computer",
        })
        const no = await call(s, 'POST', '/voice/hear', { body: PCM })
        expect(no.status).toBe(400)
        expect(await no.text()).toContain("isn't available")
        expect((await call(s, 'POST', '/voice/hear', { body: new Uint8Array(3) })).status).toBe(400)
        expect((await call(s, 'POST', '/voice/hear', { body: new Uint8Array(960_002) })).status).toBe(413)
    })
})
