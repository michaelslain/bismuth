// Closing an ACP chat, or its agent crashing, stops the agent's whole process group: a helper the agent's wrapper started (as
// `npx` does for the real adapters) does not outlive the chat. The stand-in `cline` starts a long-lived
// child and then becomes the agent; both pids are recorded and checked by pid. macOS/Linux only: a
// Windows agent has no group of its own. Slow-gated: it spawns real processes.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { pidAlive, waitForPidFile, waitProcessesGone } from '../support/acpFakeAgentProcess'
import { useTempHome } from '../support/tempHome'
import { tempDir } from '../helpers'
import { shouldRunSlowTests } from '../slowGate'

const describeOrSkip =
    shouldRunSlowTests(process.env) && process.platform !== 'win32' ? describe : describe.skip

const AGENT = `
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
        if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } })
        else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 'sess-1' } })
        else send({ id: m.id, result: {} })
    }
})
`

describeOrSkip('an ACP chat that ends stops its process group', () => {
    useTempHome()
    let dirs: string[] = []
    let savedPath: string | undefined
    let helperPidFile = ''
    const chats: string[] = []

    beforeEach(() => {
        savedPath = process.env.PATH
        const root = tempDir('bismuth-acp-group-')
        const bin = tempDir('bismuth-acp-group-bin-')
        dirs = [root, bin]
        helperPidFile = join(root, 'helper.pid')
        writeFileSync(join(bin, 'agent.js'), AGENT)
        writeFileSync(
            join(bin, 'cline'),
            `#!/bin/bash\n[ "$1" = "--version" ] && echo 3.0.76 && exit 0\nsleep 300 >/dev/null 2>&1 </dev/null &\necho $$ > ${JSON.stringify(helperPidFile + '.agent')}\necho $! > ${JSON.stringify(helperPidFile)}\nexec bun run ${JSON.stringify(join(bin, 'agent.js'))}\n`,
        )
        chmodSync(join(bin, 'cline'), 0o755)
        process.env.PATH = `${bin}:${savedPath ?? ''}`
    })

    afterEach(async () => {
        for (const id of chats.splice(0)) CHAT_BACKENDS.cline.closeChat(id)
        const pid = existsSync(helperPidFile) ? Number(readFileSync(helperPidFile, 'utf8').trim()) : 0
        const alive = await waitProcessesGone(pid > 0 ? [pid] : [])
        // A survivor is stopped by its exact pid so a failed run leaves nothing behind.
        for (const p of alive) process.kill(p, 'SIGKILL')
        if (savedPath === undefined) delete process.env.PATH
        else process.env.PATH = savedPath
        for (const d of dirs) rmSync(d, { recursive: true, force: true })
    }, 30_000)

    test('a helper the agent started is gone after the chat closes', async () => {
        const id = 'acp-group-' + Date.now()
        chats.push(id)
        const col = makeChatFrameCollector(20_000)
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: dirs[0]!, sink: col.sink, text: 'hello' })
        const helper = await waitForPidFile(helperPidFile, 15_000)
        expect(pidAlive(helper)).toBe(true)
        CHAT_BACKENDS.cline.closeChat(id)
        expect(await waitProcessesGone([helper], 10_000)).toEqual([])
        expect(() => process.kill(helper, 0)).toThrow()
    }, 40_000)

    test('a helper the agent started is gone after the agent crashes', async () => {
        const id = 'acp-crash-' + Date.now()
        chats.push(id)
        const col = makeChatFrameCollector(20_000)
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: dirs[0]!, sink: col.sink, text: 'hello' })
        const helper = await waitForPidFile(helperPidFile, 15_000)
        const agent = Number(readFileSync(`${helperPidFile}.agent`, 'utf8').trim())
        expect(pidAlive(helper)).toBe(true)
        process.kill(agent, 'SIGKILL')
        expect(await waitProcessesGone([helper], 10_000)).toEqual([])
        expect(CHAT_BACKENDS.cline.hasSession(id)).toBe(false)
    }, 40_000)
})
