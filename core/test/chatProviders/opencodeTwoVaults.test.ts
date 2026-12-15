// Two open vaults, one core process: each vault's opencode chats get that vault's own Bismuth MCP.
// The server's injected config names the vault (`BISMUTH_VAULT`) and a server keeps one config for
// its life, so a vault with nothing hidden rides an open server of its own. The stand-in server
// (../support/fakeOpencodeV2.ts) reports the config it was spawned with on `GET /__env`.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as oc from '../../src/chatProviders/opencode/opencode'
import {
    opencodeSlotKey,
    runningOpencodeServerPids,
    stopAllOpencodeServers,
} from '../../src/chatProviders/opencode/opencodeServer'
import { pidAlive } from '../support/acpFakeAgentProcess'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { useTempHome } from '../support/tempHome'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'

useSpawnBudget()
useTempHome()

const FAKE = join(import.meta.dir, '../support/fakeOpencodeV2.ts')

let binDir = ''
let vaultA = ''
let vaultB = ''
let savedPath: string | undefined
let chat = 0

type LogEntry = { method: string; path: string; body: { text?: string } | null }

/** The Bismuth MCP stand-in a vault's chats are given. */
const launch = () => ({
    command: ['/stand-in/bismuth-mcp'],
    environment: { BISMUTH_CLI: '/stand-in/bismuth' },
})

/** The `bismuth` MCP entry of the config the server behind `url` was spawned with. */
async function mcpOf(url: string) {
    const r = (await fetch(`${url}/__env`).then(r => r.json())) as {
        config: string | null
    }
    return r.config
        ? (JSON.parse(r.config).mcp?.bismuth as
              | { environment: Record<string, string> }
              | undefined)
        : undefined
}

async function serverOf(vault: string) {
    const c = (await oc.opencodeClient(vault)) as { url?: string } | null
    if (!c?.url) throw new Error(`no opencode server for ${vault}`)
    return c.url
}

async function open(vault: string) {
    const id = `two-${++chat}`
    const c = makeChatFrameCollector()
    oc.openSession(id, vault, c.sink)
    await c.waitFor(f => f.type === 'session')
    return { id, ...c }
}

beforeAll(() => {
    binDir = realpathSync(tempDir('bismuth-fake-opencode-two-'))
    vaultA = realpathSync(tempDir('bismuth-two-vault-a-'))
    vaultB = realpathSync(tempDir('bismuth-two-vault-b-'))
    mkdirSync(join(binDir, 'bin'))
    const stub = join(binDir, 'bin', 'opencode')
    writeFileSync(
        stub,
        `#!/bin/bash\nexport FAKE_OPENCODE_EXTRAS=1\nexport FAKE_OPENCODE_STORE=${JSON.stringify(join(binDir, 'store.json'))}\nexec bun run ${JSON.stringify(FAKE)} "$@"\n`,
    )
    chmodSync(stub, 0o755)
    savedPath = process.env.PATH
    process.env.PATH = `${join(binDir, 'bin')}:${savedPath ?? ''}`
    oc.resetOpencode()
    oc.setOpencodeMcpLaunch(launch)
})

afterAll(async () => {
    oc.resetOpencode()
    const pids = runningOpencodeServerPids()
    stopAllOpencodeServers()
    for (const pid of pids) for (let i = 0; i < 50 && pidAlive(pid); i++) await Bun.sleep(100)
    expect(pids.filter(pidAlive)).toEqual([])
    process.env.PATH = savedPath
    rmSync(binDir, { recursive: true, force: true })
    rmSync(vaultA, { recursive: true, force: true })
    rmSync(vaultB, { recursive: true, force: true })
})

describe('opencodeSlotKey', () => {
    test('a vault with nothing hidden has an open slot of its own; a confined one keeps its confinement key', () => {
        expect(opencodeSlotKey({ kind: 'open' }, '/a')).not.toBe(
            opencodeSlotKey({ kind: 'open' }, '/b'),
        )
        expect(opencodeSlotKey({ kind: 'open' })).toBe('open')
        expect(
            opencodeSlotKey(
                { kind: 'wrapped', key: 'k1', profilePath: '/p' },
                '/a',
            ),
        ).toBe('k1')
    })
})

describe('two vaults share one core process', () => {
    test("each vault's chats are on a server whose Bismuth MCP names that vault", async () => {
        const a = await open(vaultA)
        const b = await open(vaultB)
        const urlA = await serverOf(vaultA)
        const urlB = await serverOf(vaultB)
        expect(urlA).not.toBe(urlB)
        expect((await mcpOf(urlA))?.environment).toMatchObject({
            BISMUTH_VAULT: vaultA,
            BISMUTH_MCP_CHANNEL: 'chat',
            BISMUTH_CLI: '/stand-in/bismuth',
        })
        expect((await mcpOf(urlB))?.environment.BISMUTH_VAULT).toBe(vaultB)
        oc.closeChat(a.id)
        oc.closeChat(b.id)
    })

    test("a turn in the first vault runs on the first vault's server after the second opened", async () => {
        const a = await open(vaultA)
        const b = await open(vaultB)
        const from = a.frames.length
        oc.sendMessage(a.id, 'hello from a', vaultA, a.sink)
        await a.waitFor(f => f.type === 'done' && a.frames.indexOf(f) >= from)
        const prompted = async (url: string) =>
            (
                (await fetch(`${url}/__log`).then(r => r.json())) as LogEntry[]
            )
                .filter(e => e.path.endsWith('/prompt'))
                .map(e => e.body?.text)
        expect(await prompted(await serverOf(vaultA))).toEqual(['hello from a'])
        expect(await prompted(await serverOf(vaultB))).toEqual([])
        expect((await mcpOf(await serverOf(vaultA)))?.environment.BISMUTH_VAULT).toBe(vaultA)
        oc.closeChat(a.id)
        oc.closeChat(b.id)
    })

    test('a call that names no vault reaches the server asked for last', async () => {
        await serverOf(vaultA)
        await Bun.sleep(5)
        const last = await serverOf(vaultB)
        const bare = (await oc.opencodeClient()) as { url?: string } | null
        expect(bare?.url).toBe(last)
    })
})

describe('what a vault remembers stays with that vault', () => {
    test("opening the second vault leaves the first vault's server, and its config holds none of the second's limits", async () => {
        // Only the server spawned while FAKE_LMSTUDIO_URL is set lists a loopback provider.
        const lm = Bun.serve({
            port: 0,
            fetch: req =>
                new URL(req.url).pathname === '/api/v0/models'
                    ? Response.json({
                          data: [
                              {
                                  id: 'qwen/qwen3.5-9b',
                                  state: 'loaded',
                                  loaded_context_length: 8192,
                              },
                          ],
                      })
                    : new Response('no', { status: 404 }),
        })
        const lmUrl = `http://127.0.0.1:${lm.port}`
        const configOf = async (url: string) =>
            (
                (await fetch(`${url}/__env`).then(r => r.json())) as {
                    config: string | null
                }
            ).config ?? ''
        try {
            oc.resetOpencode()
            oc.setOpencodeMcpLaunch(launch)
            const a1 = await open(vaultA)
            const urlA = await serverOf(vaultA)
            const pidsA = runningOpencodeServerPids()
            process.env.FAKE_LMSTUDIO_URL = lmUrl
            const b = await open(vaultB)
            const urlB = await serverOf(vaultB)
            delete process.env.FAKE_LMSTUDIO_URL
            const a2 = await open(vaultA)
            expect(await configOf(urlB)).toContain('qwen/qwen3.5-9b')
            expect(await serverOf(vaultA)).toBe(urlA)
            expect(await serverOf(vaultB)).toBe(urlB)
            expect(await configOf(urlA)).not.toContain('qwen/qwen3.5-9b')
            expect(runningOpencodeServerPids().filter(p => pidsA.includes(p))).toEqual(pidsA)
            for (const c of [a1, a2, b]) oc.closeChat(c.id)
        } finally {
            delete process.env.FAKE_LMSTUDIO_URL
            lm.stop(true)
        }
    })
})
