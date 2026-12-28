import { test, expect, afterEach, afterAll } from 'bun:test'
import { tempDir, sweepTempDirs } from './tempDirs'
import { writeFileSync, chmodSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs'
import { guardOutsideWrites, unguardOutsideWrites } from '../../core/src/outsideWrite'
import { agentWriteRoots } from '../../core/src/visibilityCliGate'
import { join } from 'node:path'
import type { CallToolRequest } from '@modelcontextprotocol/sdk/types.js'
import { handleCallTool, server, ALL_TOOL_NAMES } from '../src/server'
import { AI_TURN_TIMEOUT_MS, cliTimeoutMs, LONG_TIMEOUT_MS } from '../src/cli'

// Reviewer's point: reverting just the one-line `bismuth_cli` wiring in
// server.ts (while leaving cliToolResult itself intact) passed every test in
// cli.test.ts, because those only exercise the helpers directly — never the actual switch/case
// dispatch an agent's tool call goes through. These tests call the exported `handleCallTool`
// (the same function `server.setRequestHandler(CallToolRequestSchema, ...)` registers) with a
// fabricated MCP request, so a regression in the wiring itself — not just the helpers — fails.

const originalBismuthCli = process.env.BISMUTH_CLI

afterEach(() => {
    if (originalBismuthCli === undefined) delete process.env.BISMUTH_CLI
    else process.env.BISMUTH_CLI = originalBismuthCli
})

afterAll(sweepTempDirs)

function callTool(name: string, args: Record<string, unknown> = {}) {
    const request: CallToolRequest = {
        method: 'tools/call',
        params: { name, arguments: args },
    }
    return handleCallTool(request)
}

test('dispatching bismuth_cli through the real handler flags a failing invocation as isError', async () => {
    const result = await callTool('bismuth_cli', {
        args: ['definitely-not-a-command'],
    })
    expect(result.isError).toBe(true)
}, 30_000)

test('dispatching bismuth_cli through the real handler leaves a clean help call unflagged', async () => {
    delete process.env.BISMUTH_CLI
    const result = await callTool('bismuth_cli', { args: ['--help'] })
    expect(result.isError).not.toBe(true)
}, 30_000)

test('outside a daemon-enabled vault the server lists only bismuth_cli', async () => {
    const saved = { mem: process.env.BISMUTH_MEMORY_DIR, vault: process.env.BISMUTH_VAULT, cwd: process.cwd() }
    const empty = tempDir('mcp-tools-')
    delete process.env.BISMUTH_MEMORY_DIR
    delete process.env.BISMUTH_VAULT
    process.chdir(empty)
    try {
        const handlers = (server as unknown as {
            _requestHandlers: Map<string, (r: unknown, e: unknown) => Promise<{ tools: { name: string }[] }>>
        })._requestHandlers
        const { tools } = await handlers.get('tools/list')!({ method: 'tools/list' }, {})
        expect(tools.map(t => t.name)).toEqual(['bismuth_cli'])
    } finally {
        process.chdir(saved.cwd)
        if (saved.mem !== undefined) process.env.BISMUTH_MEMORY_DIR = saved.mem
        if (saved.vault !== undefined) process.env.BISMUTH_VAULT = saved.vault
    }
})

test('remember type description lists profile, hub and now', () => {
    const handlers = (server as unknown as {
        _requestHandlers: Map<string, (r: unknown, e: unknown) => Promise<{ tools: { name: string; inputSchema: { properties: { type?: { description: string } } } }[] }>>
    })._requestHandlers
    const saved = process.env.BISMUTH_MEMORY_DIR
    process.env.BISMUTH_MEMORY_DIR = join(tempDir('mcp-rt-'), '.daemon', 'memory')
    return handlers.get('tools/list')!({ method: 'tools/list' }, {}).then(({ tools }) => {
        if (saved === undefined) delete process.env.BISMUTH_MEMORY_DIR
        else process.env.BISMUTH_MEMORY_DIR = saved
        const desc = tools.find(t => t.name === 'remember')!.inputSchema.properties.type!.description
        expect(desc).toBe('person | project | workflow | fact | preference | daily | auto | profile | hub | now')
    })
})

test('ALL_TOOL_NAMES is bismuth_cli plus the memory tools, with no duplicates', () => {
    expect([...ALL_TOOL_NAMES].sort()).toEqual(['bismuth_cli', 'forget', 'recall', 'remember'])
})

test('bismuth_cli runs the CLI in the session working directory, so a flagless command reaches its vault', async () => {
    const dir = tempDir('mcp-cwd-')
    const bin = join(dir, 'bismuth')
    writeFileSync(bin, '#!/bin/sh\npwd -P\n')
    chmodSync(bin, 0o755)
    process.env.BISMUTH_CLI = bin
    const vault = tempDir('mcp-cwd-vault-')
    const origCwd = process.cwd()
    try {
        process.chdir(vault)
        const result = await callTool('bismuth_cli', { args: ['task', 'list'] })
        expect((result.content[0] as { text: string }).text.trim()).toBe(realpathSync(vault))
    } finally {
        process.chdir(origCwd)
    }
})

test('ocr and pdf get minutes through bismuth_cli, everything else two', () => {
    expect(cliTimeoutMs(['ocr', 'x.pdf'])).toBe(LONG_TIMEOUT_MS)
    expect(cliTimeoutMs(['link-writes', 'run', 'id'])).toBe(LONG_TIMEOUT_MS)
    expect(cliTimeoutMs(['pdf', 'pages', 'x.pdf'])).toBe(LONG_TIMEOUT_MS)
    expect(cliTimeoutMs(['transcribe', 'notes/scan.pdf'])).toBe(LONG_TIMEOUT_MS)
    expect(cliTimeoutMs(['transcribe', 'setup'])).toBe(LONG_TIMEOUT_MS)
    expect(LONG_TIMEOUT_MS).toBeGreaterThan(10 * 60_000)
    // longer than the 300 s an ask gives its own turn
    expect(cliTimeoutMs(['ask', 'q'])).toBe(AI_TURN_TIMEOUT_MS)
    expect(AI_TURN_TIMEOUT_MS).toBeGreaterThan(300_000)
    expect(cliTimeoutMs(['task', 'list'])).toBe(120_000)
    expect(cliTimeoutMs([])).toBe(120_000)
})

test('the spawned CLI always sees a BISMUTH_MCP_CHANNEL, so doctor treats MCP calls as an agent', async () => {
    const dir = tempDir('mcp-channel-')
    const bin = join(dir, 'bismuth')
    writeFileSync(bin, '#!/bin/sh\necho "channel=$BISMUTH_MCP_CHANNEL"\n')
    chmodSync(bin, 0o755)
    process.env.BISMUTH_CLI = bin
    const saved = process.env.BISMUTH_MCP_CHANNEL
    delete process.env.BISMUTH_MCP_CHANNEL
    const unset = await callTool('bismuth_cli', { args: ['doctor', '--fix'] })
    expect((unset.content[0] as { text: string }).text.trim()).toBe('channel=daemon')
    process.env.BISMUTH_MCP_CHANNEL = 'chat'
    const chat = await callTool('bismuth_cli', { args: ['doctor', '--fix'] })
    expect((chat.content[0] as { text: string }).text.trim()).toBe('channel=chat')
    if (saved === undefined) delete process.env.BISMUTH_MCP_CHANNEL
    else process.env.BISMUTH_MCP_CHANNEL = saved
})

test('remember and forget in a memory folder that links out of the vault ask the person and write nothing there', async () => {
    const vault = realpathSync(tempDir('mcp-outside-vault-'))
    const out = realpathSync(tempDir('mcp-outside-'))
    writeFileSync(join(vault, '.settings'), 'daemon:\n  enabled: true\n')
    writeFileSync(join(out, 'old.md'), 'kept')
    mkdirSync(join(vault, '.daemon'))
    symlinkSync(out, join(vault, '.daemon', 'memory'))
    const saved = { mem: process.env.BISMUTH_MEMORY_DIR, vault: process.env.BISMUTH_VAULT }
    process.env.BISMUTH_VAULT = vault
    process.env.BISMUTH_MEMORY_DIR = join(vault, '.daemon', 'memory')
    delete process.env.BISMUTH_CLI
    guardOutsideWrites(agentWriteRoots([]))
    try {
        for (const [tool, args, dir] of [['remember', { name: 'new', content: '--x' }, join(vault, '.daemon', 'memory')], ['forget', { name: 'old' }, out]] as const) {
            process.env.BISMUTH_MEMORY_DIR = dir
            const result = await callTool(tool, args)
            expect(result.isError, tool).toBe(true)
            expect((result.content[0] as { text: string }).text, tool).toContain('waits in the vault')
        }
        expect(readdirSync(out)).toEqual(['old.md'])
        expect(readdirSync(join(vault, '.daemon', 'pages')).filter(n => n.endsWith('.md'))).toHaveLength(2)
    } finally {
        unguardOutsideWrites()
        if (saved.mem === undefined) delete process.env.BISMUTH_MEMORY_DIR
        else process.env.BISMUTH_MEMORY_DIR = saved.mem
        if (saved.vault === undefined) delete process.env.BISMUTH_VAULT
        else process.env.BISMUTH_VAULT = saved.vault
    }
}, 30_000)

/** What the `recall` tool answers in `vault`, by note name. */
async function recalled(vault: string, channel: string | undefined, args: Record<string, unknown>): Promise<string[]> {
    const keys = ['BISMUTH_MEMORY_DIR', 'BISMUTH_VAULT', 'BISMUTH_MCP_CHANNEL'] as const
    const saved = keys.map(k => [k, process.env[k]] as const)
    for (const k of keys) delete process.env[k]
    process.env.BISMUTH_VAULT = vault
    if (channel) process.env.BISMUTH_MCP_CHANNEL = channel
    try {
        const r = await callTool('recall', args)
        const text = (r.content[0] as { text: string }).text
        expect(r.isError, text).not.toBe(true)
        const { notes, more, count } = JSON.parse(text) as { count: number; notes: { name: string }[]; more: { name: string }[] }
        expect(count).toBe(notes.length + more.length)
        return [...notes, ...more].map(n => n.name).sort()
    } finally {
        for (const [k, v] of saved) if (v === undefined) delete process.env[k]
            else process.env[k] = v
    }
}

test('recall shows no note of a hidden folder that the memory folder, or a folder in it, is a link to', async () => {
    const vaultOf = (memory: (vault: string) => void) => {
        const vault = realpathSync(tempDir('mcp-recall-'))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n  Chat: chat-only\ndaemon:\n  enabled: true\n')
        for (const d of ['Private', 'Chat', 'Open', '.daemon']) {
            mkdirSync(join(vault, d))
            writeFileSync(join(vault, d, `${d}.md`), 'zebra\n')
        }
        memory(vault)
        return vault
    }
    const at = (vault: string) => join(vault, '.daemon', 'memory')
    const query = { query: 'zebra' }

    for (const channel of ['chat', 'daemon', undefined])
        expect(await recalled(vaultOf(v => symlinkSync(join(v, 'Private'), at(v))), channel, query)).toEqual([])
    const chat = vaultOf(v => symlinkSync(join(v, 'Chat'), at(v)))
    expect(await recalled(chat, 'chat', query)).toEqual(['Chat'])
    expect(await recalled(chat, 'daemon', query)).toEqual([])
    expect(await recalled(vaultOf(v => symlinkSync(join(v, 'Open'), at(v))), 'daemon', query)).toEqual(['Open'])

    const inside = vaultOf(v => {
        mkdirSync(at(v))
        writeFileSync(join(at(v), 'own.md'), 'zebra\n')
        symlinkSync(join(v, 'Private'), join(at(v), 'linked'))
    })
    expect(await recalled(inside, 'chat', { ...query, folder: 'linked' })).toEqual([])
    expect(await recalled(inside, 'chat', query)).toEqual(['own'])

    // a graph the person keeps outside the vault is all theirs
    const mine = realpathSync(tempDir('mcp-recall-mine-'))
    writeFileSync(join(mine, 'kept.md'), 'zebra\n')
    expect(await recalled(vaultOf(v => symlinkSync(mine, at(v))), 'daemon', query)).toEqual(['kept'])
})
