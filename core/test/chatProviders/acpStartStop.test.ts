// Stop while an ACP agent starts its session: the message ends once, no prompt is sent, and no process
// is left. The stand-in agent answers initialize at once and answers session/new after a delay (or with
// an error), and records each request it receives. Slow-gated: it spawns a real process.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { abortTurn, closeChat, gate, sendMessage } from '../../src/chatProviders'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { pidAlive, waitProcessesGone } from '../support/acpFakeAgentProcess'
import { useTempHome } from '../support/tempHome'
import { tempDir } from '../helpers'
import { shouldRunSlowTests } from '../slowGate'

const describeOrSkipSlow = shouldRunSlowTests(process.env) ? describe : describe.skip

const AGENT = `
const fs = require('node:fs')
const log = process.env.START_LOG
const delay = Number(process.env.START_DELAY || 0)
const fail = !!process.env.START_FAIL
const send = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n')
let buf = ''
process.stdin.on('data', d => {
    buf += d
    let i
    while ((i = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        const m = JSON.parse(line)
        if (m.id === undefined) continue
        fs.appendFileSync(log, m.method + '\\n')
        if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } })
        else if (m.method === 'session/new')
            setTimeout(() => send(fail ? { id: m.id, error: { code: -32000, message: 'no session' } } : { id: m.id, result: { sessionId: 'sess-1' } }), delay)
        else if (m.method === 'session/prompt') send({ id: m.id, result: { stopReason: 'end_turn' } })
        else send({ id: m.id, result: {} })
    }
})
`

describeOrSkipSlow('Stop while an ACP session starts', () => {
    useTempHome()
    let dirs: string[] = []
    let savedPath: string | undefined
    let log = ''
    let pidFile = ''
    const chats: string[] = []
    const keys = ['START_LOG', 'START_DELAY', 'START_FAIL']
    let savedEnv: Record<string, string | undefined> = {}

    beforeEach(() => {
        savedPath = process.env.PATH
        savedEnv = Object.fromEntries(keys.map(k => [k, process.env[k]]))
        const root = tempDir('bismuth-acp-startstop-')
        const bin = tempDir('bismuth-acp-startstop-bin-')
        dirs = [root, bin]
        log = join(root, 'requests.log')
        pidFile = join(root, 'agent.pid')
        writeFileSync(join(bin, 'agent.js'), AGENT)
        writeFileSync(
            join(bin, 'cline'),
            `#!/bin/bash\n[ "$1" = "--version" ] && echo 3.0.76 && exit 0\necho $$ > ${JSON.stringify(pidFile)}\nexec bun run ${JSON.stringify(join(bin, 'agent.js'))}\n`,
        )
        chmodSync(join(bin, 'cline'), 0o755)
        process.env.PATH = `${bin}:${savedPath ?? ''}`
        process.env.START_LOG = log
        process.env.START_DELAY = '2500'
        delete process.env.START_FAIL
    })

    afterEach(async () => {
        for (const id of chats.splice(0)) CHAT_BACKENDS.cline.closeChat(id)
        const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : 0
        const alive = await waitProcessesGone(pid > 0 ? [pid] : [])
        if (savedPath === undefined) delete process.env.PATH
        else process.env.PATH = savedPath
        for (const [k, v] of Object.entries(savedEnv))
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
        for (const d of dirs) rmSync(d, { recursive: true, force: true })
        if (alive.length) throw new Error(`agent pid(s) ${alive.join(', ')} survived`)
    }, 30_000)

    const requests = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
    const wait = async (check: () => boolean, what: string) => {
        const end = Date.now() + 15_000
        while (Date.now() < end) {
            if (check()) return
            await new Promise(r => setTimeout(r, 50))
        }
        throw new Error(`timeout waiting for ${what}`)
    }
    const count = (frames: { type: string }[], type: string) => frames.filter(f => f.type === type).length

    test('Stop during session/new ends the message once, sends no prompt and leaves no process', async () => {
        const id = 'acp-startstop-' + Date.now()
        chats.push(id)
        const col = makeChatFrameCollector(20_000)
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: dirs[0]!, sink: col.sink, text: 'hello' })
        await wait(() => requests().includes('session/new'), 'session/new')
        const pid = Number(readFileSync(pidFile, 'utf8').trim())
        CHAT_BACKENDS.cline.abortTurn?.(id)
        await wait(() => !CHAT_BACKENDS.cline.hasSession(id), 'the session to close')
        expect(await waitProcessesGone([pid])).toEqual([])
        // Past the delay: the late answer starts nothing.
        await new Promise(r => setTimeout(r, 3000))
        expect(requests()).not.toContain('session/prompt')
        expect(count(col.frames, 'result')).toBe(1)
        expect(count(col.frames, 'done')).toBe(1)
        expect(count(col.frames, 'error')).toBe(0)
        expect(pidAlive(pid)).toBe(false)
    }, 40_000)

    test('a failed session/new ends the message with one error and no result', async () => {
        process.env.START_DELAY = '100'
        process.env.START_FAIL = '1'
        const id = 'acp-startfail-' + Date.now()
        chats.push(id)
        const col = makeChatFrameCollector(20_000)
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: dirs[0]!, sink: col.sink, text: 'hello' })
        await col.waitFor(f => f.type === 'error')
        await wait(() => !CHAT_BACKENDS.cline.hasSession(id), 'the session to close')
        await new Promise(r => setTimeout(r, 500))
        expect(count(col.frames, 'error')).toBe(1)
        expect(count(col.frames, 'result')).toBe(0)
        expect(count(col.frames, 'done')).toBe(0)
        expect(requests()).not.toContain('session/prompt')
    }, 40_000)

    test('the router ends the message once when Stop lands while the session starts and a second send waits on the check', async () => {
        const id = 'acp-routerstop-' + Date.now()
        chats.push(id)
        const col = makeChatFrameCollector(20_000)
        sendMessage(id, 'hello', dirs[0]!, col.sink, undefined, undefined, 'cline')
        await wait(() => requests().includes('session/new'), 'session/new')
        const realResolve = gate.resolve
        let release: () => void = () => {}
        const held = new Promise<void>(r => (release = r))
        gate.resolve = async (...a) => {
            await held
            return realResolve(...a)
        }
        try {
            sendMessage(id, 'second', dirs[0]!, col.sink, undefined, undefined, 'cline')
            abortTurn(id)
            release()
            await wait(() => !CHAT_BACKENDS.cline.hasSession(id), 'the session to close')
            await new Promise(r => setTimeout(r, 3000))
        } finally {
            release()
            gate.resolve = realResolve
        }
        expect(count(col.frames, 'result')).toBe(1)
        expect(count(col.frames, 'done')).toBe(1)
        expect(requests()).not.toContain('session/prompt')
        closeChat(id)
    }, 40_000)
})
