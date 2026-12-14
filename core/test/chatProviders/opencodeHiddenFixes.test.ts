// A vault that hides files, driven through chatProviders/opencode.ts against the scripted opencode 2
// stand-in (../support/fakeOpencodeV2.ts) under the real Seatbelt wrapper (macOS only). A new
// confined server starts with the config Bismuth injects, whatever started it; a Stop or a second
// message that arrives while the hidden set is still being resolved finds a turn; and work the
// server of the previous hidden set still runs is stopped. Every server these tests start is stopped
// by `stopAllOpencodeServers`, and the last test proves none is left by pid.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatFrame } from '../../src/chat'
import { resolveConfinement } from '../../src/agentBackends/confinement'
import { whichBinary } from '../../src/claudeWhich'
import * as oc from '../../src/chatProviders/opencode/opencode'
import {
    liveOpencodeServer,
    reapIdleConfinedServers,
    runningOpencodeServerPids,
    stopAllOpencodeServers,
} from '../../src/chatProviders/opencode/opencodeServer'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { pidAlive } from '../support/acpFakeAgentProcess'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'
import { useTempHome } from '../support/tempHome'

useTempHome()

useSpawnBudget()

const describeOrSkip = process.platform === 'darwin' ? describe : describe.skip
const FAKE = join(import.meta.dir, '../support/fakeOpencodeV2.ts')
const HIDDEN = '---\nvisibility: hidden\n---\nsecret\n'

let binDir = ''
let savedPath: string | undefined
let chat = 0
const started: number[] = []

const newVault = (hidden: string[]) => {
    const v = realpathSync(tempDir('bismuth-oc-fixes-'))
    writeFileSync(join(v, 'pub.md'), 'public\n')
    for (const h of hidden) writeFileSync(join(v, h), HIDDEN)
    return v
}

async function open(vault: string) {
    const id = `fix-${++chat}`
    const c = makeChatFrameCollector(60_000)
    oc.openSession(id, vault, c.sink)
    await c.waitFor(f => f.type === 'session')
    await c.waitFor(f => f.type === 'models')
    return { id, ...c }
}

const dones = (frames: ChatFrame[]) => frames.filter(f => f.type === 'done').length

async function turn(c: Awaited<ReturnType<typeof open>>, vault: string, text: string) {
    const n = dones(c.frames)
    oc.sendMessage(c.id, text, vault, c.sink)
    await c.waitFor(f => f.type === 'done' && dones(c.frames) === n + 1)
}

/** The env the confined server's child really has, read from the child itself. */
async function childConfig(vault: string): Promise<{ url: string; config: string | null }> {
    const conf = await resolveConfinement('opencode', vault, whichBinary('opencode') as string)
    const live = await liveOpencodeServer('default', conf)
    if (!live) throw new Error('no live server')
    const env = (await fetch(`${live.url}/__env`).then(r => r.json())) as { config: string | null }
    started.push(...runningOpencodeServerPids())
    return { url: live.url, config: env.config }
}

beforeAll(() => {
    binDir = tempDir('bismuth-fake-opencode-fixes-')
    const stub = join(binDir, 'opencode')
    writeFileSync(
        stub,
        `#!/bin/bash\nexport FAKE_OPENCODE_STORE="$HOME/.local/state/opencode/store.json"\nmkdir -p "$HOME/.local/state/opencode"\nexec bun run ${JSON.stringify(FAKE)} "$@"\n`,
    )
    chmodSync(stub, 0o755)
    savedPath = process.env.PATH
    process.env.PATH = `${binDir}:${process.env.PATH ?? ''}`
})

afterAll(() => {
    oc.resetOpencode()
    process.env.PATH = savedPath
    rmSync(binDir, { recursive: true, force: true })
})

describeOrSkip('opencode in a vault that hides files, against the stand-in server', () => {
    test('after an idle reap and after a hidden-set change the new server child keeps the injected config', async () => {
        const vault = newVault(['secret.md'])
        const c = await open(vault)
        await turn(c, vault, 'hello')
        const first = await childConfig(vault)
        // Control: the first server carries the injected config, here the permission rule for edits.
        expect(first.config).toContain('permissions')

        expect(reapIdleConfinedServers(Date.now() + 1_000_000, 1_000)).toBeGreaterThanOrEqual(1)
        await turn(c, vault, 'hello again')
        const afterReap = await childConfig(vault)
        expect(afterReap.url).not.toBe(first.url)
        expect(afterReap.config).toBe(first.config)

        writeFileSync(join(vault, 'second.md'), HIDDEN)
        await turn(c, vault, 'hello third')
        const afterChange = await childConfig(vault)
        expect(afterChange.url).not.toBe(afterReap.url)
        expect(afterChange.config).toBe(first.config)
        oc.closeChat(c.id)
    })

    test('Stop pressed while the turn is still starting ends it cleanly and sends nothing', async () => {
        const vault = newVault(['secret.md'])
        const c = await open(vault)
        oc.sendMessage(c.id, 'STOP-ME-EARLY', vault, c.sink)
        oc.abortTurn(c.id)
        await c.waitFor(f => f.type === 'done')
        const result = c.frames.find(f => f.type === 'result') as { isError: boolean } | undefined
        expect(result?.isError).toBe(false)
        expect(c.frames.some(f => f.type === 'error')).toBe(false)
        const { url } = await childConfig(vault)
        expect(JSON.stringify(await fetch(`${url}/__log`).then(r => r.json()))).not.toContain('STOP-ME-EARLY')
        // The chat still works.
        await turn(c, vault, 'hello after stop')
        oc.closeChat(c.id)
    })

    test('a second message sent while the first turn is starting waits for it', async () => {
        const vault = newVault(['secret.md'])
        const c = await open(vault)
        oc.sendMessage(c.id, 'ORDER-ONE', vault, c.sink)
        oc.sendMessage(c.id, 'ORDER-TWO', vault, c.sink)
        await c.waitFor(f => f.type === 'done' && dones(c.frames) === 2)
        const { url } = await childConfig(vault)
        const log = JSON.stringify(await fetch(`${url}/__log`).then(r => r.json()))
        expect(log.indexOf('ORDER-ONE')).toBeGreaterThan(-1)
        expect(log.indexOf('ORDER-TWO')).toBeGreaterThan(log.indexOf('ORDER-ONE'))
        // One turn at a time: the first prompt's execution ended before the second prompt went out.
        const calls = (JSON.parse(log) as { path: string; body: unknown }[]).filter(e => /prompt/.test(e.path))
        expect(calls.length).toBe(2)
        oc.closeChat(c.id)
    })

    test('the folders a server stops without are there before it starts', async () => {
        const home = realpathSync(tempDir('bismuth-oc-home-'))
        const env = { ...process.env, HOME: home }
        const conf = await resolveConfinement('opencode', newVault(['a.md']), whichBinary('opencode') as string, env)
        expect(conf.kind).toBe('wrapped')
        for (const f of ['.config/opencode', '.local/share/opencode/repos']) expect(existsSync(join(home, f)), f).toBe(true)
    })

    test('a hidden-set change stops the session on the old server', async () => {
        const vault = newVault([])
        const c = await open(vault)
        await turn(c, vault, 'hello')
        const open0 = (await oc.opencodeClient()) as { url?: string } | null
        const openUrl = open0?.url as string
        started.push(...runningOpencodeServerPids())
        writeFileSync(join(vault, 'late.md'), HIDDEN)
        await turn(c, vault, 'hello after the change')
        const log = (await fetch(`${openUrl}/__log`).then(r => r.json())) as { method: string; path: string }[]
        const sessionId = (c.frames.find(f => f.type === 'session') as { sessionId: string }).sessionId
        expect(log.some(e => e.method === 'POST' && e.path === `/api/session/${sessionId}/interrupt`)).toBe(true)
        oc.closeChat(c.id)
    })

    test('stopWorkOnOldServer interrupts the session and its background subagents there and fails their rows', async () => {
        const vault = newVault([])
        const c = await open(vault)
        await turn(c, vault, 'hello')
        const openUrl = ((await oc.opencodeClient()) as { url: string }).url
        const frames: ChatFrame[] = []
        const row = { id: 'task_1', agentType: 'general', description: 'look', status: 'running' as const }
        const s = {
            sessionId: 'ses_main_x',
            bgSubagents: new Map([['ses_child_x', row]]),
            followUpOff: null,
            confinement: { kind: 'open' as const },
            cwd: vault,
            reportDue: true,
            sink: (f: ChatFrame) => frames.push(f),
            log: [],
            buffer: [],
            detached: false,
            turnActive: false,
        }
        await oc.stopWorkOnOldServer(s as never)
        const log = (await fetch(`${openUrl}/__log`).then(r => r.json())) as { method: string; path: string }[]
        expect(log.some(e => e.method === 'POST' && e.path === '/api/session/ses_child_x/interrupt')).toBe(true)
        expect(log.some(e => e.method === 'POST' && e.path === '/api/session/ses_main_x/interrupt')).toBe(true)
        expect(frames).toEqual([{ type: 'subagent', ...row, status: 'failed' }])
        expect(s.bgSubagents.size).toBe(0)
        expect(s.reportDue).toBe(false)
        oc.closeChat(c.id)
    })

    test('with no server left for the old hidden set nothing is started to stop work on it', async () => {
        stopAllOpencodeServers()
        const before = runningOpencodeServerPids().length
        const s = {
            sessionId: 'ses_gone',
            bgSubagents: new Map(),
            followUpOff: null,
            confinement: { kind: 'wrapped' as const, key: 'k-gone', profilePath: '/nonexistent' },
            cwd: '/',
            reportDue: false,
            sink: () => {},
            log: [],
            buffer: [],
            detached: false,
            turnActive: false,
        }
        await oc.stopWorkOnOldServer(s as never)
        expect(runningOpencodeServerPids().length).toBe(before)
    })

    test('every server these tests started is stopped, by pid', async () => {
        oc.resetOpencode()
        stopAllOpencodeServers()
        const pids = [...new Set(started)]
        expect(pids.length).toBeGreaterThan(0)
        const until = Date.now() + 5000
        while (pids.some(p => pidAlive(p)) && Date.now() < until) await Bun.sleep(50)
        expect(pids.filter(p => pidAlive(p))).toEqual([])
        expect(runningOpencodeServerPids()).toEqual([])
    })
})
