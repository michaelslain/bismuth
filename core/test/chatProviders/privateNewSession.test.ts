// A chat marked private stays private for every session started in it, on every backend: the router
// keeps the mark and each driver reads it when it creates a session. Each case closes the session
// underneath the router (as a grace timeout or an ended agent does), starts another and looks for the
// backend's erase. Stand-in binaries on PATH; macOS/Linux only; slow-gated: it spawns real processes.
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as router from '../../src/chatProviders'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import * as erasers from '../../src/chatProviders/privateErase'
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
        send({ id: m.id, result: m.method === 'session/new' ? { sessionId: 'sess-1' } : {} })
    }
})
`

async function until(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 15_000
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out')
        await Bun.sleep(25)
    }
}

describeOrSkip('a private chat starting another session', () => {
    useTempHome()
    let vault = ''
    let opencodeLog = ''
    let savedPath: string | undefined

    beforeAll(() => {
        const bin = tempDir('bismuth-private-bin-')
        vault = tempDir('bismuth-private-vault-')
        opencodeLog = join(bin, 'opencode.log')
        const stub = (name: string, body: string) => {
            writeFileSync(join(bin, name), body)
            chmodSync(join(bin, name), 0o755)
        }
        writeFileSync(join(bin, 'agent.js'), AGENT)
        stub(
            'cline',
            `#!/bin/bash\n[ "$1" = "--version" ] && echo 3.0.76 && exit 0\nexec bun run ${JSON.stringify(join(bin, 'agent.js'))}\n`,
        )
        stub('codex', '#!/bin/bash\nexit 0\n')
        stub(
            'opencode',
            `#!/bin/bash\necho "$*" >> ${JSON.stringify(opencodeLog)}\nexport FAKE_OPENCODE_NO_SERVE=1\nexec bun run ${JSON.stringify(FAKE_OPENCODE)} "$@"\n`,
        )
        savedPath = process.env.PATH
        process.env.PATH = `${bin}:${savedPath ?? ''}`
    })

    afterAll(() => {
        resetOpencode()
        process.env.PATH = savedPath
    })

    test('an ACP agent', async () => {
        const erase = spyOn(erasers.PRIVATE_ERASERS, 'cline').mockImplementation(async () => {})
        const id = `private-acp-${Date.now()}`
        const cline = CHAT_BACKENDS.cline
        try {
            router.setPrivate(id, true)
            for (const n of [1, 2]) {
                cline.openSession({ chatId: id, cwd: vault, sink: makeChatFrameCollector().sink })
                expect(await cline.whenReady!(id)).toBe(true)
                cline.closeChat(id)
                await until(() => erase.mock.calls.length === n)
            }
        } finally {
            router.closeChat(id)
            erase.mockRestore()
        }
    }, 30_000)

    test('codex', async () => {
        const erase = spyOn(erasers, 'eraseCodexThread').mockImplementation(async () => {})
        const id = `private-codex-${Date.now()}`
        const codex = CHAT_BACKENDS.codex
        try {
            router.setPrivate(id, true)
            for (const n of [1, 2]) {
                codex.resumeSession({
                    chatId: id,
                    cwd: vault,
                    sink: makeChatFrameCollector().sink,
                    sessionId: `th_${n}`,
                })
                codex.closeChat(id)
                await until(() => erase.mock.calls.length === n)
            }
        } finally {
            router.closeChat(id)
            erase.mockRestore()
        }
    }, 30_000)

    test('opencode', async () => {
        const id = `private-opencode-${Date.now()}`
        const opencode = CHAT_BACKENDS.opencode
        const deleted = () =>
            existsSync(opencodeLog)
                ? readFileSync(opencodeLog, 'utf8')
                      .split('\n')
                      .filter(l => l.startsWith('session delete'))
                      .map(l => l.replace(' --standalone', ''))
                : []
        try {
            router.setPrivate(id, true)
            for (const n of [1, 2]) {
                opencode.resumeSession({
                    chatId: id,
                    cwd: vault,
                    sink: makeChatFrameCollector().sink,
                    sessionId: `ses_private_${n}`,
                })
                await opencode.whenReady!(id)
                opencode.closeChat(id)
                await until(() => deleted().length === n)
            }
            expect(deleted()).toEqual(['session delete ses_private_1', 'session delete ses_private_2'])
        } finally {
            router.closeChat(id)
        }
    }, 30_000)
})
