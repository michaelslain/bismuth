// What a chat does while its opencode session is still opening: every verb finds the one session being
// opened. The stand-in server (../support/fakeOpencodeV2.ts) waits at a gate the test holds
// (../support/holdGate.ts), so each test acts inside the opening, never after a delay.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatFrame } from '../../src/chat'
import * as router from '../../src/chatProviders'
import { runHeadlessTurn } from '../../src/chatProviders/headlessTurn'
import * as oc from '../../src/chatProviders/opencode/opencode'
import { runningOpencodeServerPids } from '../../src/chatProviders/opencode/opencodeServer'
import { makeChatFrameCollector, type ChatFrameCollector } from '../support/chatFrameCollector'
import { startHoldGate, type HoldGate } from '../support/holdGate'
import { useTempHome } from '../support/tempHome'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'

useSpawnBudget()
useTempHome()

const FAKE = join(import.meta.dir, '../support/fakeOpencodeV2.ts')
const CREATE = /^POST \/api\/session$/

type LogEntry = { method: string; path: string; body: { text?: string } | null }

let dir = ''
let vault = ''
let savedPath: string | undefined
let gate: HoldGate
let chat = 0
let id = ''

/** Puts an `opencode` on PATH that runs `script`, and starts from a driver that knows nothing. */
function install(name: string, script: string) {
    oc.resetOpencode()
    const bin = join(dir, name)
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'opencode'), `#!/bin/bash\nexport FAKE_OPENCODE_GATE=${gate.url}\n${script}\n`)
    chmodSync(join(bin, 'opencode'), 0o755)
    process.env.PATH = `${bin}:${savedPath ?? ''}`
}

const installV2 = () =>
    install('v2', `export FAKE_OPENCODE_EXTRAS=1\nexec bun run ${JSON.stringify(FAKE)} "$@"`)

async function journal(): Promise<LogEntry[]> {
    const url = ((await oc.opencodeClient()) as { url?: string } | null)?.url
    if (!url) throw new Error('no opencode server')
    return (await fetch(`${url}/__log`).then(r => r.json())) as LogEntry[]
}

/** The journal from now on. */
async function newRequests() {
    const before = (await journal()).length
    return async () => (await journal()).slice(before)
}

const creates = (log: LogEntry[]) => log.filter(e => e.method === 'POST' && e.path === '/api/session').length
const deleted = (log: LogEntry[]) => log.filter(e => e.method === 'DELETE').map(e => e.path.split('/').pop())
const prompts = (log: LogEntry[]) => log.filter(e => e.path.endsWith('/prompt'))
const texts = (log: LogEntry[]) => prompts(log).map(e => e.body?.text)
/** The session each prompt went to. */
const promptedIn = (log: LogEntry[]) => [...new Set(prompts(log).map(e => e.path.split('/')[3]))]

const count = (c: ChatFrameCollector, type: ChatFrame['type']) => c.frames.filter(f => f.type === type).length
const dones = (c: ChatFrameCollector, n: number) => c.waitFor(() => count(c, 'done') >= n)
const sessionOf = (c: ChatFrameCollector) =>
    c.waitFor(f => f.type === 'session').then(f => (f as Extract<ChatFrame, { type: 'session' }>).sessionId)

async function until(ok: () => Promise<boolean>) {
    while (!(await ok())) await Bun.sleep(10)
}

/** A finished conversation in the server's store, whose chat is closed. */
async function pastConversation(text: string) {
    const c = makeChatFrameCollector()
    oc.sendMessage('past', text, vault, c.sink)
    await dones(c, 1)
    const sessionId = await sessionOf(c)
    oc.closeChat('past')
    return sessionId
}

beforeAll(() => {
    dir = realpathSync(tempDir('bismuth-oc-opening-'))
    vault = realpathSync(tempDir('bismuth-oc-opening-vault-'))
    savedPath = process.env.PATH
    gate = startHoldGate()
})

beforeEach(() => {
    id = `opening-${++chat}`
})

afterEach(() => {
    gate.releaseAll()
    oc.closeChat(id)
})

afterAll(() => {
    oc.resetOpencode()
    process.env.PATH = savedPath
    gate.stop()
})

describe('while the server is still starting', () => {
    test('two opens and several messages make one session, and the newest sink has the frames', async () => {
        installV2()
        const held = gate.hold(/^SERVE$/)
        const old = makeChatFrameCollector()
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, old.sink)
        oc.sendMessage(id, 'one', vault, old.sink)
        await held.reached
        oc.openSession(id, vault, c.sink)
        oc.sendMessage(id, 'two', vault, c.sink)
        oc.sendMessage(id, 'three', vault, c.sink)
        expect(oc.sessionCount()).toBe(1)
        held.release()
        await dones(c, 3)
        const log = await journal()
        expect(creates(log)).toBe(1)
        expect(texts(log)).toEqual(['one', 'two', 'three'])
        expect(promptedIn(log)).toEqual([await sessionOf(c)])
        expect(count(c, 'session')).toBe(1)
        expect(old.frames).toEqual([])
    })

    test('a chat closed before its server is up makes no session, and opens again at once', async () => {
        installV2()
        const held = gate.hold(/^SERVE$/)
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, c.sink)
        oc.setModel(id, 'opencode/free-one')
        oc.sendMessage(id, 'closed', vault, c.sink)
        await held.reached
        oc.closeChat(id)
        expect(oc.hasSession(id)).toBe(false)
        const again = makeChatFrameCollector()
        oc.openSession(id, vault, again.sink)
        oc.sendMessage(id, 'fresh', vault, again.sink)
        held.release()
        await dones(again, 1)
        const log = await journal()
        expect(creates(log)).toBe(1)
        expect(texts(log)).toEqual(['fresh'])
        // The pick went with the chat that was closed.
        expect(JSON.stringify(log.map(e => e.body))).not.toContain('free-one')
        expect(c.frames).toEqual([])
    })

    test('in run mode the waiting messages run in order in one session', async () => {
        const runs = join(dir, 'runs')
        install(
            'run',
            `export FAKE_OPENCODE_NO_SERVE=1 FAKE_OPENCODE_RUN_LOG=${JSON.stringify(runs)}\nexec bun run ${JSON.stringify(FAKE)} "$@"`,
        )
        const held = gate.hold(/^SERVE$/)
        const c = makeChatFrameCollector()
        oc.sendMessage(id, 'stopped', vault, c.sink)
        await held.reached
        oc.abortTurn(id)
        await dones(c, 1)
        oc.sendMessage(id, 'one', vault, c.sink)
        oc.sendMessage(id, 'two', vault, c.sink)
        expect(existsSync(runs)).toBe(false)
        held.release()
        await dones(c, 3)
        const argvs = readFileSync(runs, 'utf8')
            .trim()
            .split('\n')
            .map(l => (JSON.parse(l) as { argv: string[] }).argv)
        const sessionId = await sessionOf(c)
        expect(argvs.map(a => a[a.indexOf('-s') + 1] === sessionId)).toEqual([false, true])
        const said = oc.transcriptLog(id)?.frames.filter(f => f.type === 'user-message')
        expect(said).toEqual(['stopped', 'one', 'two'].map(text => ({ type: 'user-message', text })))
    })
})

describe('while the session is being created', () => {
    beforeAll(async () => {
        installV2()
        // The server is up before any test here, so only what a test holds is waited for.
        await pastConversation('warm up')
    })

    test('two messages in one tick with no open run in one session, in order', async () => {
        const since = await newRequests()
        const c = makeChatFrameCollector()
        oc.sendMessage(id, 'one', vault, c.sink)
        oc.sendMessage(id, 'two', vault, c.sink)
        await dones(c, 2)
        const log = await since()
        expect(creates(log)).toBe(1)
        expect(texts(log)).toEqual(['one', 'two'])
    })

    test('Stop ends the waiting turn once, sends nothing of it, and the next message runs', async () => {
        const since = await newRequests()
        const held = gate.hold(CREATE)
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, c.sink)
        oc.sendMessage(id, 'one', vault, c.sink)
        oc.sendMessage(id, 'two', vault, c.sink)
        await held.reached
        router.abortTurn(id)
        router.abortTurn(id)
        await dones(c, 1)
        expect(c.frames).toEqual([
            { type: 'result', isError: false, numTurns: 1, costUsd: null },
            { type: 'done' },
        ])
        oc.sendMessage(id, 'three', vault, c.sink)
        held.release()
        await dones(c, 2)
        const log = await since()
        expect(creates(log)).toBe(1)
        expect(texts(log)).toEqual(['three'])
        expect(count(c, 'result')).toBe(2)
    })

    test('Stop with no message waiting leaves the opening alone', async () => {
        const held = gate.hold(CREATE)
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, c.sink)
        await held.reached
        oc.abortTurn(id)
        expect(c.frames).toEqual([])
        held.release()
        await sessionOf(c)
        oc.sendMessage(id, 'one', vault, c.sink)
        await dones(c, 1)
        expect(count(c, 'assistant-text')).toBeGreaterThan(0)
    })

    test('closing erases the session being made, and the chat opens afresh at once', async () => {
        const since = await newRequests()
        const held = gate.hold(CREATE)
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, c.sink)
        oc.sendMessage(id, 'closed', vault, c.sink)
        oc.sendMessage(id, 'closed too', vault, c.sink)
        await held.reached
        router.closeChat(id)
        expect(oc.hasSession(id)).toBe(false)
        const again = makeChatFrameCollector()
        oc.openSession(id, vault, again.sink)
        oc.sendMessage(id, 'fresh', vault, again.sink)
        held.release()
        await dones(again, 1)
        await until(async () => deleted(await since()).length > 0)
        const log = await since()
        const fresh = await sessionOf(again)
        expect(creates(log)).toBe(2)
        expect(deleted(log).length).toBe(1)
        expect(deleted(log)).not.toContain(fresh)
        expect(texts(log)).toEqual(['fresh'])
        expect(promptedIn(log)).toEqual([fresh])
        expect(c.frames).toEqual([])
    })

    test('a headless turn aborted before its session opens sends nothing and erases it', async () => {
        const since = await newRequests()
        const open = oc.sessionCount()
        const held = gate.hold(CREATE)
        const stop = new AbortController()
        const run = runHeadlessTurn({
            backend: 'opencode',
            cwd: vault,
            text: 'headless',
            model: 'acme/paid',
            signal: stop.signal,
        }).catch((e: Error) => e.message)
        await held.reached
        stop.abort()
        expect(await run).toBe('opencode turn was stopped')
        held.release()
        await until(async () => deleted(await since()).length > 0)
        expect(creates(await since())).toBe(1)
        expect(texts(await since())).toEqual([])
        expect(oc.sessionCount()).toBe(open)
    })

    test('a headless turn that times out before its session opens sends nothing and erases it', async () => {
        const since = await newRequests()
        const open = oc.sessionCount()
        const held = gate.hold(CREATE)
        let made = false
        void held.reached.then(() => (made = true))
        const run = runHeadlessTurn({ backend: 'opencode', cwd: vault, text: 'headless', timeoutMs: 1_500 })
        expect(await run.catch((e: Error) => e.message)).toBe('opencode turn timed out after 1500 ms')
        held.release()
        // On a machine so slow that no session was asked for yet, there is none to erase.
        if (made) await until(async () => deleted(await since()).length > 0)
        expect(texts(await since())).toEqual([])
        expect(oc.sessionCount()).toBe(open)
    })

    test('every early pick rides the first turn, through a second open and a Stop', async () => {
        const since = await newRequests()
        const held = gate.hold(CREATE)
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, c.sink)
        router.setModel(id, 'opencode/free-one')
        router.setEffort(id, 'high')
        oc.sendMessage(id, 'stopped', vault, c.sink)
        await held.reached
        oc.abortTurn(id)
        oc.openSession(id, vault, c.sink)
        router.setModel(id, 'acme/paid')
        router.setAgent(id, 'plan')
        router.setPermissionMode(id, 'acceptEdits')
        oc.sendMessage(id, 'go', vault, c.sink)
        held.release()
        await dones(c, 2)
        const log = await since()
        expect(texts(log)).toEqual(['go'])
        expect(log.filter(e => e.path.endsWith('/model')).map(e => e.body) as unknown[]).toEqual([
            { model: { providerID: 'acme', id: 'paid', variant: 'high' } },
        ])
        expect(log.filter(e => e.path.endsWith('/agent') && e.method === 'POST').length).toBe(1)
        expect(oc.transcriptLog(id)?.header.find(f => f.type === 'agents')).toMatchObject({ current: 'plan' })
        expect(c.frames.filter(f => f.type === 'manifest').at(-1)).toMatchObject({
            manifest: { permissionMode: 'acceptEdits' },
        })
    })

    test('a window that drops and comes back finds the session that was opening', async () => {
        const since = await newRequests()
        const held = gate.hold(CREATE)
        const gone = makeChatFrameCollector()
        oc.sendMessage(id, 'one', vault, gone.sink)
        await held.reached
        expect(router.detachSink(id, gone.sink)).toBe(true)
        router.scheduleClose(id, 60_000)
        held.release()
        await until(async () => oc.transcriptLog(id)?.turnActive === false)
        const c = makeChatFrameCollector()
        expect(router.rebindSink(id, c.sink)).toBe(true)
        expect(count(c, 'session')).toBe(1)
        expect(count(c, 'assistant-text')).toBeGreaterThan(0)
        expect(gone.frames).toEqual([])
        expect(texts(await since())).toEqual(['one'])
    })

    test('an opening that fails says so once, and the next message opens the chat again', async () => {
        const since = await newRequests()
        const held = gate.hold(CREATE)
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, c.sink)
        oc.sendMessage(id, 'one', vault, c.sink)
        oc.sendMessage(id, 'two', vault, c.sink)
        await held.reached
        held.release('fail')
        await c.waitFor(f => f.type === 'error')
        expect(c.frames).toEqual([
            { type: 'error', code: 'spawn', message: 'The opencode server could not start a session.' },
        ])
        expect(oc.hasSession(id)).toBe(false)
        oc.sendMessage(id, 'again', vault, c.sink)
        await dones(c, 1)
        expect(texts(await since())).toEqual(['again'])
    })
})

describe('a resume while the chat is opening', () => {
    beforeAll(installV2)

    test('of another conversation replaces the one opening', async () => {
        const past = await pastConversation('earlier')
        const since = await newRequests()
        const held = gate.hold(CREATE)
        const c = makeChatFrameCollector()
        oc.openSession(id, vault, c.sink)
        oc.sendMessage(id, 'for the new chat', vault, c.sink)
        await held.reached
        oc.resumeSession(id, past, vault, c.sink)
        oc.sendMessage(id, 'for the past chat', vault, c.sink)
        held.release()
        await dones(c, 1)
        await until(async () => deleted(await since()).length > 0)
        const log = await since()
        expect(await sessionOf(c)).toBe(past)
        expect(count(c, 'session')).toBe(1)
        expect(texts(log)).toEqual(['for the past chat'])
        expect(promptedIn(log)).toEqual([past])
        expect(deleted(log)).not.toContain(past)
    })

    test('of the same conversation joins it, and one history reaches the newest window', async () => {
        const past = await pastConversation('earlier')
        const since = await newRequests()
        const held = gate.hold(new RegExp(`^GET /api/session/${past}$`))
        const old = makeChatFrameCollector()
        const c = makeChatFrameCollector()
        router.resumeSession(id, past, vault, old.sink, undefined, 'opencode')
        await held.reached
        router.sendMessage(id, 'next', vault, old.sink, undefined, undefined, 'opencode')
        await until(async () => oc.transcriptLog(id)?.turnActive === true)
        router.resumeSession(id, past, vault, c.sink, undefined, 'opencode')
        // The second resume has reached the driver once its own read of the stored messages is asked for.
        await until(async () => (await since()).filter(e => e.path.includes('/message')).length === 2)
        held.release()
        await dones(c, 1)
        const history = (await c.waitFor(f => f.type === 'history')) as Extract<ChatFrame, { type: 'history' }>
        const said = history.frames.filter(f => f.type === 'user-message').map(f => (f as { text: string }).text)
        expect(said.filter(t => t === 'earlier').length).toBe(1)
        expect(count(c, 'history')).toBe(1)
        expect(old.frames).toEqual([])
        const log = await since()
        expect(creates(log)).toBe(0)
        expect(texts(log)).toEqual(['next'])
        expect(promptedIn(log)).toEqual([past])
    })

    test('a closed resume leaves the stored conversation, unless the chat is private', async () => {
        const past = await pastConversation('earlier')
        const since = await newRequests()
        const at = new RegExp(`^GET /api/session/${past}$`)
        for (const isPrivate of [false, true]) {
            const held = gate.hold(at)
            const c = makeChatFrameCollector()
            oc.resumeSession(id, past, vault, c.sink)
            await held.reached
            oc.setPrivate(id, isPrivate)
            const settled = oc.whenReady(id)
            oc.closeChat(id)
            held.release()
            expect(await settled).toBe(false)
            expect(deleted(await since())).toEqual(isPrivate ? [past] : [])
        }
    })
})

describe('opencode 1', () => {
    test('a chat closed while its session is created is erased, and one left open runs every message', async () => {
        const requests = join(dir, 'v1.log')
        const server = join(dir, 'v1.ts')
        writeFileSync(
            server,
            `import { appendFileSync } from 'node:fs'
if (process.argv[2] === '--version') { console.log('1.4.0'); process.exit(0) }
if (process.argv[2] !== 'serve') process.exit(0)
let n = 0
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 0, async fetch(req) {
    const path = new URL(req.url).pathname
    const text = req.method === 'POST' ? ((await req.json().catch(() => null))?.parts?.[0]?.text ?? '') : ''
    if (path === '/event') return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"server.connected","properties":{}}\\n\\n')) } }), { headers: { 'content-type': 'text/event-stream' } })
    if (req.method !== 'GET') appendFileSync(${JSON.stringify(requests)}, (req.method + ' ' + path + ' ' + text).trim() + '\\n')
    if (path === '/session' && req.method === 'POST') {
        const id = 'ses_' + ++n
        await fetch(process.env.FAKE_OPENCODE_GATE, { method: 'POST', body: 'POST /session' })
        return Response.json({ id, title: '' })
    }
    if (path.endsWith('/message') && req.method === 'POST') return Response.json({ info: {}, parts: [] })
    return Response.json([])
} })
console.log('opencode server listening on http://127.0.0.1:' + server.port)
`,
        )
        install('v1', `exec bun run ${JSON.stringify(server)} "$@"`)
        const log = () => readFileSync(requests, 'utf8').trim().split('\n')
        const held = gate.hold(/^POST \/session$/)
        const closed = makeChatFrameCollector()
        oc.openSession(id, vault, closed.sink)
        oc.sendMessage(id, 'closed', vault, closed.sink)
        await held.reached
        oc.closeChat(id)
        held.release()
        await until(async () => log().length > 1)
        expect(log()).toEqual(['POST /session', 'DELETE /session/ses_1'])
        const c = makeChatFrameCollector()
        oc.sendMessage(id, 'one', vault, c.sink)
        oc.sendMessage(id, 'two', vault, c.sink)
        await dones(c, 2)
        expect(log().slice(2)).toEqual([
            'POST /session',
            'POST /session/ses_2/message one',
            'POST /session/ses_2/message two',
        ])
    })
})

test('no server these tests started is left', async () => {
    oc.resetOpencode()
    await until(async () => runningOpencodeServerPids().length === 0)
})
