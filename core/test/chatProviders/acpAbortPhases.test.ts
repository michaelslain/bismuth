// A Stop pressed while an ACP agent hangs in any phase but the hidden-file check ends the turn: the
// 8 s timer kills the agent, and a Stop pressed during the check ends the turn when the check returns,
// before any swap or prompt, the chat gets exactly one `done`, becomes idle, and the next message runs.
// The agent here answers initialize, session/new and session/prompt, and never answers the one method
// named by FAKE_HANG (session/load or session/set_config_option).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { setAbortGraceMs, setHeldCheckDelayMs } from '../../src/chatProviders/acp/driver'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { makeAcpFakeAgentStubDir, waitForPidFile, waitProcessesGone } from '../support/acpFakeAgentProcess'
import { useTempHome } from '../support/tempHome'
import { shouldRunSlowTests } from '../slowGate'
import { hasSandbox } from '../support/machine'
import { tempDir } from '../tempDirs'

const AGENT = `
import { createInterface } from 'node:readline'
const hang = process.env.FAKE_HANG
const send = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n')
const shape = {
    configOptions: [
        { id: 'model-config', name: 'Model', category: 'model', type: 'select',
          options: [{ value: 'fake-model-x', name: 'X' }, { value: 'fake-model-y', name: 'Y' }],
          currentValue: 'fake-model-x' },
    ],
}
createInterface({ input: process.stdin }).on('line', line => {
    const m = JSON.parse(line)
    if (m.id === undefined) return
    if (m.method === hang) return
    if (m.method === 'initialize')
        send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } })
    else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 's-' + process.pid, ...shape } })
    else if (m.method === 'session/load') send({ id: m.id, result: { ...shape } })
    else if (m.method === 'session/prompt') send({ id: m.id, result: { stopReason: 'end_turn' } })
    else send({ id: m.id, result: {} })
})
`

const describeOrSkip = shouldRunSlowTests(process.env) ? describe : describe.skip
const vaultDir = tempDir('bismuth-acp-phase-vault-')
const backend = CHAT_BACKENDS.cline

describeOrSkip('Stop while the agent hangs in a phase before the prompt', () => {
    useTempHome()
    let stubDir = ''
    let pidDir = ''
    let pidFile = ''
    const saved: Record<string, string | undefined> = {}
    const chatIds: string[] = []

    /** The stand-in on PATH, recording its pid at `file`. */
    function writeStub(file: string) {
        pidFile = file
        // cline is asked its version before it may run in a vault that hides files.
        writeFileSync(
            join(stubDir, 'cline'),
            `#!/bin/bash\n[ "$1" = --version ] && { echo 3.0.80; exit 0; }\necho $$ > ${JSON.stringify(file)}\nexec bun run ${JSON.stringify(join(pidDir, 'agent.ts'))} "$@"\n`,
        )
        chmodSync(join(stubDir, 'cline'), 0o755)
    }

    beforeEach(() => {
        for (const k of ['PATH', 'CLINE_DIR', 'FAKE_HANG']) saved[k] = process.env[k]
        pidDir = tempDir('bismuth-acp-phase-pid-')
        pidFile = join(pidDir, 'agent.pid')
        const script = join(pidDir, 'agent.ts')
        writeFileSync(script, AGENT)
        stubDir = makeAcpFakeAgentStubDir('bismuth-acp-phase-stub-', 'cline', script, pidFile)
        writeStub(pidFile)
        process.env.PATH = `${stubDir}:${saved.PATH ?? ''}`
        process.env.CLINE_DIR = join(stubDir, 'cline-home')
        setAbortGraceMs(300)
    })

    afterEach(async () => {
        setAbortGraceMs()
        setHeldCheckDelayMs()
        for (const k of Object.keys(saved)) {
            if (saved[k] === undefined) delete process.env[k]
            else process.env[k] = saved[k]
        }
        for (const id of chatIds.splice(0)) backend.closeChat(id)
        const pid = await waitForPidFile(pidFile).catch(() => 0)
        if (pid) expect(await waitProcessesGone([pid])).toEqual([])
        rmSync(stubDir, { recursive: true, force: true })
        rmSync(pidDir, { recursive: true, force: true })
    }, 15_000)

    const dones = (frames: { type: string }[]) => frames.filter(f => f.type === 'done').length

    async function expectIdleAfterStop(id: string, c: ReturnType<typeof makeChatFrameCollector>) {
        backend.abortTurn(id)
        await c.waitFor(f => f.type === 'done')
        await Bun.sleep(600)
        expect(dones(c.frames)).toBe(1)
        // Idle again: the next message runs to its own `done`.
        delete process.env.FAKE_HANG
        backend.sendMessage({ chatId: id, cwd: vaultDir, sink: c.sink, text: 'again' })
        await c.waitFor(f => f.type === 'done' && dones(c.frames) === 2)
    }

    test('session/load that never answers', async () => {
        process.env.FAKE_HANG = 'session/load'
        const id = 'phase-load-' + Date.now()
        chatIds.push(id)
        const c = makeChatFrameCollector(12_000)
        backend.resumeSession!({ chatId: id, cwd: vaultDir, sink: c.sink, sessionId: 'old-session' } as never)
        // The session registers once its confinement is resolved; a message sent before would open a second one.
        await Bun.sleep(400)
        backend.sendMessage({ chatId: id, cwd: vaultDir, sink: c.sink, text: 'hello' })
        await Bun.sleep(500)
        expect(dones(c.frames)).toBe(0)
        await expectIdleAfterStop(id, c)
    }, 20_000)

    test('session/set_config_option that never answers', async () => {
        process.env.FAKE_HANG = 'session/set_config_option'
        const id = 'phase-config-' + Date.now()
        chatIds.push(id)
        const c = makeChatFrameCollector(12_000)
        backend.sendMessage({ chatId: id, cwd: vaultDir, sink: c.sink, text: 'hello' })
        await c.waitFor(f => f.type === 'done')
        backend.setModel!(id, 'fake-model-y')
        backend.sendMessage({ chatId: id, cwd: vaultDir, sink: c.sink, text: 'second' })
        await Bun.sleep(500)
        expect(dones(c.frames)).toBe(1)
        backend.abortTurn(id)
        await c.waitFor(f => f.type === 'done' && dones(c.frames) === 2)
        await Bun.sleep(600)
        expect(dones(c.frames)).toBe(2)
        delete process.env.FAKE_HANG
        backend.sendMessage({ chatId: id, cwd: vaultDir, sink: c.sink, text: 'again' })
        await c.waitFor(f => f.type === 'done' && dones(c.frames) === 3)
    }, 20_000)

    test.skipIf(!hasSandbox)('a Stop during the hidden-file check ends the turn before a reload that would hang', async () => {
        process.env.FAKE_HANG = 'session/load'
        const vault = realpathSync(tempDir('bismuth-acp-phase-held-'))
        // A confined agent writes only in its vault, so its pid is recorded there.
        writeStub(join(vault, 'agent.pid'))
        const id = 'phase-check-' + Date.now()
        chatIds.push(id)
        const c = makeChatFrameCollector(12_000)
        backend.sendMessage({ chatId: id, cwd: vault, sink: c.sink, text: 'hello' })
        await c.waitFor(f => f.type === 'done')
        const first = await waitForPidFile(pidFile)
        // A changed hidden set means a new process that loads the session, which never answers.
        writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\nsecret\n')
        setHeldCheckDelayMs(1200)
        backend.sendMessage({ chatId: id, cwd: vault, sink: c.sink, text: 'second' })
        await Bun.sleep(300)
        backend.abortTurn(id)
        await c.waitFor(f => f.type === 'done' && dones(c.frames) === 2)
        setHeldCheckDelayMs()
        await Bun.sleep(600)
        expect(dones(c.frames)).toBe(2)
        expect(c.frames.some(f => f.type === 'error')).toBe(false)
        // Idle again: the next message loads the session under the new set and runs.
        delete process.env.FAKE_HANG
        backend.sendMessage({ chatId: id, cwd: vault, sink: c.sink, text: 'again' })
        await c.waitFor(f => f.type === 'done' && dones(c.frames) === 3)
        expect(await waitForPidFile(pidFile)).not.toBe(first)
    }, 25_000)
})
