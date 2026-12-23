// What codex starts outside its own sandbox is wrapped or disabled when the vault hides files, and a
// Stop that lands before the process exists ends the turn. The end-to-end proof, with the real codex,
// is in codexHidden.test.ts.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as codex from '../../src/chatProviders/codex/driver'
import { buildCodexExecArgs } from '../../src/chatProviders/codex/driver'
import {
    mcpServersOff,
    planMcpServers, type CodexMcpEntry } from '../../src/chatProviders/codex/mcpConfinement'
import { SANDBOX_EXEC_PATH } from '../../src/agentBackends/sandboxWrapper'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { tempDir } from '../tempDirs'
import { useTempHome } from '../support/tempHome'

useTempHome()

const PROFILE = '/v/.daemon/tmp/sandbox/visibility-x.sb'
const stdio = (name: string, command: string, args: string[] = []): CodexMcpEntry => ({
    name,
    enabled: true,
    transport: { type: 'stdio', command, args },
})
const http = (name: string, url: string): CodexMcpEntry => ({ name, enabled: true, transport: { type: 'streamable_http', url } })

describe('planMcpServers', () => {
    test('a stdio server runs behind the profile and keeps its own env out of the plan', () => {
        const plan = planMcpServers([stdio('a.b "c"', '/bin/x', ['--k', 'v w'])], [], PROFILE)
        expect(plan['a.b "c"']).toEqual({ command: SANDBOX_EXEC_PATH, args: ['-f', PROFILE, '/bin/x', '--k', 'v w'] })
    })

    test('without a profile every stdio server is disabled and Bismuth adds none', () => {
        const ours = [{ name: 'bismuth', command: '/b/mcp', args: [], env: [] }]
        expect(planMcpServers([stdio('u', '/bin/x')], ours, null)).toEqual({ u: { enabled: false } })
    })

    test('an http server on this machine is disabled, one on another host is left alone', () => {
        const plan = planMcpServers(
            [http('near', 'http://localhost:9/mcp'), http('near2', 'http://127.0.0.1:9/mcp'), http('far', 'https://example.com/mcp')],
            [],
            PROFILE,
        )
        expect(plan).toEqual({ near: { enabled: false }, near2: { enabled: false } })
    })

    test('an unknown transport and a disabled server', () => {
        const plan = planMcpServers([{ name: 'odd', enabled: true, transport: { type: 'pipe' } }, { ...stdio('off', '/bin/x'), enabled: false }], [], PROFILE)
        expect(plan).toEqual({ odd: { enabled: false } })
    })

    test("Bismuth's server is wrapped and carries its env", () => {
        const ours = [{ name: 'bismuth', command: '/b/mcp', args: ['--x'], env: [{ name: 'BISMUTH_VAULT', value: '/v' }] }]
        expect(planMcpServers([], ours, PROFILE).bismuth).toEqual({
            command: SANDBOX_EXEC_PATH,
            args: ['-f', PROFILE, '/b/mcp', '--x'],
            env: { BISMUTH_VAULT: '/v' },
        })
    })
})

describe('buildCodexExecArgs', () => {
    const base = { jsonFlag: '--json' as const, cwd: '/v', threadId: null, imagePaths: [] }
    const servers = [{ name: 'bismuth', command: '/b/mcp', args: [], env: [{ name: 'K', value: 'v' }] }]

    test('without hidden files the servers ride as before', () => {
        const args = buildCodexExecArgs({ ...base, mcpServers: servers })
        expect(args).toContain('mcp_servers.bismuth.command="/b/mcp"')
        expect(args).toContain('mcp_servers.bismuth.env.K="v"')
        expect(args.some(a => a.startsWith('notify=') || a.startsWith('features.'))).toBe(false)
    })

    test('with hidden files the confined overrides replace them', () => {
        const args = buildCodexExecArgs({ ...base, mcpServers: servers, mcpConfinedArgs: ['--config', 'mcp_servers={}'] })
        expect(args).toContain('mcp_servers={}')
        expect(args.some(a => a.startsWith('mcp_servers.bismuth'))).toBe(false)
    })
})

describe('a Stop before the process exists', () => {
    let binDir = ''
    let vault = ''
    let savedPath: string | undefined
    beforeAll(() => {
        binDir = tempDir('bismuth-fake-codex-abort-')
        vault = tempDir('bismuth-codex-abort-vault-')
        const stub = join(binDir, 'codex')
        writeFileSync(stub, `#!/bin/bash\nif [ "$1" = "exec" ]; then touch ${JSON.stringify(join(binDir, 'ran'))}; fi\nexit 0\n`)
        chmodSync(stub, 0o755)
        savedPath = process.env.PATH
        process.env.PATH = `${binDir}:${process.env.PATH ?? ''}`
    })
    afterAll(() => {
        process.env.PATH = savedPath
        rmSync(binDir, { recursive: true, force: true })
        rmSync(vault, { recursive: true, force: true })
    })

    test('the turn ends without starting codex', async () => {
        const c = makeChatFrameCollector(10_000)
        codex.openSession('abort-window', vault, c.sink)
        codex.sendMessage('abort-window', 'hi', vault, c.sink)
        codex.abortTurn('abort-window')
        await c.waitFor(f => f.type === 'done')
        expect(existsSync(join(binDir, 'ran'))).toBe(false)
        expect(c.frames.some(f => f.type === 'result' && f.isError === false)).toBe(true)
        codex.closeChat('abort-window')
    })
})

describe('every early end leaves the chat ready for the next message', () => {
    let binDir = ''
    let open = ''
    let hidden = ''
    let savedPath: string | undefined
    beforeAll(() => {
        binDir = tempDir('bismuth-fake-codex-early-')
        open = tempDir('bismuth-codex-early-open-')
        hidden = tempDir('bismuth-codex-early-hidden-')
        mkdirSync(join(hidden, 'Private'))
        writeFileSync(join(hidden, 'Private/a.md'), 'secret')
        writeFileSync(join(hidden, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        const stub = join(binDir, 'codex')
        // `exec` records its run; every other subcommand fails, so a hiding vault cannot list codex's servers.
        writeFileSync(
            stub,
            `#!/bin/bash\nif [ "$1" = "exec" ]; then echo run >> ${JSON.stringify(join(binDir, 'ran'))}; exit 0; fi\nexit 1\n`,
        )
        chmodSync(stub, 0o755)
        savedPath = process.env.PATH
        process.env.PATH = `${binDir}:${process.env.PATH ?? ''}`
    })
    afterAll(() => {
        process.env.PATH = savedPath
    })
    const dones = (c: ReturnType<typeof makeChatFrameCollector>, n: number) => {
        let seen = 0
        return c.waitFor(f => f.type === 'done' && ++seen >= n)
    }

    test('Stop during the check, a refusal, then the next message is sent', async () => {
        const c = makeChatFrameCollector(15_000)
        codex.openSession('early-refuse', hidden, c.sink)
        codex.sendMessage('early-refuse', 'one', hidden, c.sink)
        codex.abortTurn('early-refuse')
        await dones(c, 1)
        expect(c.frames.some(f => f.type === 'error' && f.code === 'visibility-refused')).toBe(true)
        // Nothing is hidden any more, so the next message passes the check: a stale Stop flag would end it unsent.
        writeFileSync(join(hidden, '.settings'), '')
        codex.sendMessage('early-refuse', 'two', hidden, c.sink)
        await dones(c, 2)
        expect(c.frames.filter(f => f.type === 'done').length).toBe(2)
        expect(readFileSync(join(binDir, 'ran'), 'utf8')).toBe('run\n')
        codex.closeChat('early-refuse')
    })

    test('send, Stop, send during the check: the second message runs, each turn ends once', async () => {
        const c = makeChatFrameCollector(15_000)
        codex.openSession('early-queue', open, c.sink)
        codex.sendMessage('early-queue', 'one', open, c.sink)
        codex.abortTurn('early-queue')
        codex.sendMessage('early-queue', 'two', open, c.sink)
        await dones(c, 2)
        expect(c.frames.filter(f => f.type === 'done').length).toBe(2)
        expect(readFileSync(join(binDir, 'ran'), 'utf8')).toBe('run\nrun\n')
        codex.closeChat('early-queue')
    })
})

test('switching every server off gives each a transport, so one a plugin adds does not stop codex', () => {
    const off = mcpServersOff([
        { name: 'a', enabled: true, transport: { type: 'stdio', command: 'x', args: ['secret'] } },
        { name: 'b', enabled: true, transport: { type: 'streamable_http', url: 'https://x.test/key' } },
        { name: 'c', enabled: false },
    ] as Parameters<typeof mcpServersOff>[0])
    expect(off).toEqual({
        a: { command: 'false', enabled: false },
        b: { url: 'http://127.0.0.1', enabled: false },
    })
})
