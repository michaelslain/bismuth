// A chat that names a mode when it opens has its session created in that mode, on the backends with
// modes that run a child process (claude is in claudeRespawn.test.ts). Stand-in binaries on PATH;
// macOS/Linux only; slow-gated: it spawns real processes.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as router from '../../src/chatProviders'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { resetOpencode } from '../../src/chatProviders/opencode/opencode'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { useTempHome } from '../support/tempHome'
import { useSpawnBudget } from '../spawnBudget'
import { shouldRunSlowTests } from '../slowGate'
import { tempDir } from '../tempDirs'

useSpawnBudget()

const describeOrSkip =
    process.platform !== 'win32' && shouldRunSlowTests(process.env) ? describe : describe.skip
const FAKE_OPENCODE = join(import.meta.dir, '../support/fakeOpencodeV2.ts')

const AGENT = `#!/usr/bin/env bun
const { appendFileSync } = require('node:fs')
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const modes = { currentModeId: 'auto', availableModes: ['auto', 'approve', 'smart_approve'].map(id => ({ id, name: id })) }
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
        if (m.method === 'session/set_mode' || m.method === 'session/prompt')
            appendFileSync(__dirname + '/requests.log', m.method + ' ' + (m.params.modeId ?? '') + '\\n')
        if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 'sess-1', modes } })
        else send({ id: m.id, result: m.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} })
    }
})
`

describeOrSkip('the mode a session is created in', () => {
    useTempHome()
    let vault = ''
    let requestLog = ''
    let savedPath: string | undefined
    let chats = 0
    const goose = CHAT_BACKENDS.goose

    beforeAll(() => {
        const bin = tempDir('bismuth-mode-bin-')
        vault = tempDir('bismuth-mode-vault-')
        requestLog = join(bin, 'requests.log')
        const stub = (name: string, body: string) => {
            writeFileSync(join(bin, name), body)
            chmodSync(join(bin, name), 0o755)
        }
        stub('goose', AGENT)
        stub(
            'opencode',
            `#!/bin/bash\nexport FAKE_OPENCODE_NO_SERVE=1\nexec bun run ${JSON.stringify(FAKE_OPENCODE)} "$@"\n`,
        )
        savedPath = process.env.PATH
        process.env.PATH = `${bin}:${savedPath ?? ''}`
    })

    afterAll(() => {
        process.env.PATH = savedPath
        resetOpencode()
    })

    const requests = () =>
        existsSync(requestLog) ? readFileSync(requestLog, 'utf8').trim().split('\n') : []

    /** Open a goose chat, run one turn, and return what the agent was sent. */
    async function gooseTurn(mode?: string, pickWhileOpening?: string): Promise<string[]> {
        rmSync(requestLog, { force: true })
        const id = `mode-goose-${++chats}`
        const col = makeChatFrameCollector(20_000)
        const ctx = { chatId: id, cwd: vault, sink: col.sink, permissionMode: mode }
        goose.openSession(ctx)
        if (pickWhileOpening) goose.setPermissionMode!(id, pickWhileOpening)
        goose.sendMessage({ ...ctx, permissionMode: undefined, text: 'hi' })
        await col.waitFor(f => f.type === 'done')
        goose.closeChat(id)
        return requests()
    }

    test('an ACP agent is put in the asked mode before its first turn', async () => {
        expect(await gooseTurn('bypassPermissions')).toEqual(['session/set_mode auto', 'session/prompt'])
        expect(await gooseTurn()).toEqual(['session/set_mode approve', 'session/prompt'])
    }, 30_000)

    test('a mode picked while an ACP session is created is the one it takes', async () => {
        const sent = await gooseTurn('bypassPermissions', 'default')
        expect(sent).toEqual(['session/set_mode approve', 'session/prompt'])
    }, 30_000)

    test('an opencode session is created in the asked mode', async () => {
        const id = 'mode-opencode'
        const col = makeChatFrameCollector(30_000)
        router.openSession(id, vault, col.sink, undefined, 'opencode', 'plan')
        const frame = await col.waitFor(f => f.type === 'manifest')
        router.closeChat(id)
        expect(frame).toMatchObject({ manifest: { permissionMode: 'plan' } })
    }, 40_000)
})
