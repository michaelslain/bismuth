// An ACP chat is created once: what arrives while it is still being set up (before any session
// exists) waits for that one creation, and a close or a Stop cancels it. Also the settings read a
// turn makes for its instructions. A stand-in `cline` speaks just enough ACP and records each request
// and each process. macOS/Linux only; slow-gated: it spawns real processes.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as lineRef from '../../src/chatLineRefNote'
import * as router from '../../src/chatProviders'
import { runHeadlessTurn } from '../../src/chatProviders/headlessTurn'
import { PRIVATE_ERASERS } from '../../src/chatProviders/privateErase'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { waitProcessesGone } from '../support/acpFakeAgentProcess'
import { useTempHome } from '../support/tempHome'
import { shouldRunSlowTests } from '../slowGate'
import { tempDir } from '../helpers'

const describeOrSkip =
    process.platform !== 'win32' && shouldRunSlowTests(process.env) ? describe : describe.skip

const AGENT = `#!/usr/bin/env bun
const fs = require('node:fs')
const log = process.env.OPENING_LOG
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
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
        const text = (m.params?.prompt ?? []).at(-1)?.text ?? m.params?.modelId
        fs.appendFileSync(log, m.method + (text === undefined ? '' : ' ' + text) + '\\n')
        if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } })
        else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 'sess-1', models: { currentModelId: 'a', availableModels: [{ modelId: 'a', name: 'A' }, { modelId: 'b', name: 'B' }] } } })
        else if (m.method === 'session/prompt') send({ id: m.id, result: { stopReason: 'end_turn' } })
        else send({ id: m.id, result: {} })
    }
})
`

describeOrSkip('an ACP chat that is still opening', () => {
    useTempHome()
    const cline = CHAT_BACKENDS.cline
    let dirs: string[] = []
    let savedPath: string | undefined
    let savedLog: string | undefined
    let log = ''
    let pidLog = ''
    let chats: string[] = []

    beforeEach(() => {
        savedPath = process.env.PATH
        savedLog = process.env.OPENING_LOG
        const root = tempDir('bismuth-acp-opening-')
        const bin = tempDir('bismuth-acp-opening-bin-')
        dirs = [root, bin]
        log = join(root, 'requests.log')
        pidLog = join(root, 'agents.pid')
        writeFileSync(join(bin, 'agent.js'), AGENT)
        writeFileSync(
            join(bin, 'cline'),
            `#!/bin/bash\n[ "$1" = "--version" ] && echo 3.0.76 && exit 0\necho $$ >> ${JSON.stringify(pidLog)}\nexec bun run ${JSON.stringify(join(bin, 'agent.js'))}\n`,
        )
        chmodSync(join(bin, 'cline'), 0o755)
        writeFileSync(join(bin, 'goose'), readFileSync(join(bin, 'cline')))
        chmodSync(join(bin, 'goose'), 0o755)
        process.env.PATH = `${bin}:${savedPath ?? ''}`
        process.env.OPENING_LOG = log
    })

    const pids = () =>
        existsSync(pidLog) ? readFileSync(pidLog, 'utf8').split('\n').filter(Boolean).map(Number) : []
    const requests = () =>
        existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []

    afterEach(async () => {
        for (const id of chats.splice(0)) cline.closeChat(id)
        const alive = await waitProcessesGone(pids())
        process.env.PATH = savedPath
        if (savedLog === undefined) delete process.env.OPENING_LOG
        else process.env.OPENING_LOG = savedLog
        for (const d of dirs) rmSync(d, { recursive: true, force: true })
        expect(alive).toEqual([])
    })

    const chat = () => {
        const id = `acp-opening-${chats.length}-${Date.now()}`
        chats.push(id)
        const col = makeChatFrameCollector(20_000)
        const ctx = { chatId: id, cwd: dirs[0]!, sink: col.sink }
        return { id, col, ctx }
    }
    const count = (frames: { type: string }[], type: string) => frames.filter(f => f.type === type).length
    async function until(check: () => boolean) {
        const deadline = Date.now() + 15_000
        while (!check()) {
            if (Date.now() > deadline) throw new Error('timed out')
            await Bun.sleep(25)
        }
    }
    const prompts = () => requests().filter(r => r.startsWith('session/prompt'))

    test('an open and two messages at once start one agent and run both in order', async () => {
        const c = chat()
        cline.openSession(c.ctx)
        cline.sendMessage({ ...c.ctx, text: 'one' })
        cline.sendMessage({ ...c.ctx, text: 'two' })
        await until(() => count(c.col.frames, 'done') === 2)
        // A second creation would have asked for its own session by now.
        await Bun.sleep(500)
        expect(pids()).toHaveLength(1)
        expect(requests().filter(r => r === 'session/new')).toHaveLength(1)
        expect(prompts()).toEqual(['session/prompt one', 'session/prompt two'])
    }, 30_000)

    test('a close before the session exists starts no agent', async () => {
        const c = chat()
        cline.openSession(c.ctx)
        expect(cline.hasSession(c.id)).toBe(true)
        cline.closeChat(c.id)
        await Bun.sleep(1_000)
        expect(pids()).toEqual([])
        expect(cline.hasSession(c.id)).toBe(false)
    }, 30_000)

    test('a Stop before the session exists ends the message once and starts no agent', async () => {
        const c = chat()
        cline.sendMessage({ ...c.ctx, text: 'one' })
        cline.abortTurn(c.id)
        await Bun.sleep(1_000)
        expect(c.col.frames.map(f => f.type)).toEqual(['result', 'done'])
        expect(pids()).toEqual([])
    }, 30_000)

    test('a Stop before the session exists ends the message once when a second send waits in the router', async () => {
        const c = chat()
        cline.sendMessage({ ...c.ctx, text: 'one' })
        router.sendMessage(c.id, 'two', dirs[0]!, c.col.sink, undefined, undefined, 'cline')
        router.abortTurn(c.id)
        await Bun.sleep(1_000)
        expect(c.col.frames.map(f => f.type)).toEqual(['result', 'done'])
        expect(pids()).toEqual([])
    }, 30_000)

    test('a headless turn runs on the model it picked', async () => {
        await runHeadlessTurn({ backend: 'cline', model: 'b', cwd: dirs[0]!, text: 'hi' })
        const sent = requests().filter(r => /^session\/(set_model|prompt)/.test(r))
        expect(sent).toEqual(['session/set_model b', 'session/prompt hi'])
    }, 30_000)

    test('a socket that drops before the session exists starts the grace timer', async () => {
        const c = chat()
        cline.openSession(c.ctx)
        expect(cline.detachSink(c.id, c.col.sink)).toBe(true)
        cline.scheduleClose(c.id, 1_500)
        await until(() => pids().length === 1)
        await until(() => !cline.hasSession(c.id))
        expect(c.col.frames).toEqual([])
    }, 30_000)

    test('a socket that returns before the session exists takes it over', async () => {
        const c = chat()
        cline.openSession(c.ctx)
        cline.detachSink(c.id, c.col.sink)
        cline.scheduleClose(c.id, 500)
        const next = makeChatFrameCollector(20_000)
        expect(cline.rebindSink(c.id, next.sink)).toBe(true)
        await next.waitFor(f => f.type === 'manifest')
        await Bun.sleep(1_000)
        expect(cline.hasSession(c.id)).toBe(true)
    }, 30_000)

    test('a private chat whose agent crashes is erased', async () => {
        const erase = spyOn(PRIVATE_ERASERS, 'cline').mockImplementation(async () => {})
        try {
            const c = chat()
            cline.openSession(c.ctx)
            await cline.whenReady!(c.id)
            cline.setPrivate(c.id, true)
            process.kill(pids()[0]!, 'SIGKILL')
            await until(() => erase.mock.calls.length === 1)
            expect(cline.hasSession(c.id)).toBe(false)
        } finally {
            erase.mockRestore()
        }
    }, 30_000)

    test('a crashed agent that deletes over ACP is started once more to delete the private chat', async () => {
        const erase = spyOn(PRIVATE_ERASERS, 'goose-logs').mockImplementation(async () => {})
        const goose = CHAT_BACKENDS.goose
        const c = chat()
        try {
            goose.openSession(c.ctx)
            await goose.whenReady!(c.id)
            goose.setPrivate(c.id, true)
            process.kill(pids()[0]!, 'SIGKILL')
            await until(() => erase.mock.calls.length === 1)
            expect(pids()).toHaveLength(2)
            expect(requests()).toContain('session/delete')
        } finally {
            goose.closeChat(c.id)
            erase.mockRestore()
        }
    }, 30_000)

    test('a message sent during a resume continues the resumed conversation', async () => {
        const c = chat()
        cline.resumeSession({ ...c.ctx, sessionId: 'old-1' })
        cline.sendMessage({ ...c.ctx, text: 'more' })
        await until(() => count(c.col.frames, 'done') === 1)
        await Bun.sleep(500)
        expect(pids()).toHaveLength(1)
        expect(requests()).toContain('session/load')
        expect(requests()).not.toContain('session/new')
        expect(prompts()).toEqual(['session/prompt more'])
    }, 30_000)

    test('the settings are read for the first turn only, and a Stop during that read sends nothing', async () => {
        const c = chat()
        cline.openSession(c.ctx)
        await cline.whenReady!(c.id)
        let stop = true
        const read = spyOn(lineRef, 'chatLineRefNoteFor').mockImplementation(async () => {
            if (stop) cline.abortTurn(c.id)
            return ''
        })
        try {
            cline.sendMessage({ ...c.ctx, text: 'stopped' })
            await until(() => count(c.col.frames, 'done') === 1)
            expect(prompts()).toEqual([])
            stop = false
            cline.sendMessage({ ...c.ctx, text: 'two' })
            await until(() => count(c.col.frames, 'done') === 2)
            cline.sendMessage({ ...c.ctx, text: 'three' })
            await until(() => count(c.col.frames, 'done') === 3)
            expect(prompts()).toEqual(['session/prompt two', 'session/prompt three'])
            // The stopped turn and the one that carried the instructions.
            expect(read).toHaveBeenCalledTimes(2)
        } finally {
            read.mockRestore()
        }
    }, 30_000)
})
