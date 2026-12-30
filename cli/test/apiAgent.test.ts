// `bismuth api GET` for an ai session asks as its channel, and prints nothing a core did not say it filtered
// where the vault hides a note. `bismuth serve` starts for an ai session only where nothing is hidden.
import { afterAll, beforeAll, expect } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../core/src/server'
import { tempDir } from '../../core/test/tempDirs'
import { test } from './cliHarness'

const ROOT = join(import.meta.dir, '..', '..')
const CLI = join(ROOT, 'cli', 'src', 'index.ts')
const saved = { ...process.env }
const servers: Array<{ stop: (force: boolean) => unknown }> = []

function vaultOf(files: Record<string, string>): string {
    const dir = tempDir('api-agent-vault-')
    mkdirSync(join(dir, '.daemon', 'memory'), { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return dir
}

const hiding = () => vaultOf({ '.settings': '', 'Alpha.md': 'a\n', 'Zebra Secret.md': '---\nvisibility: hidden\n---\nx\n' })
const clean = () => vaultOf({ '.settings': '', 'Alpha.md': 'a\n' })

beforeAll(() => {
    process.env.BISMUTH_RUN_DIR = tempDir('api-agent-run-')
    process.env.BISMUTH_GCAL_DIR = tempDir('api-agent-gcal-')
    process.env.BISMUTH_HOME = tempDir('api-agent-home-')
    process.env.BISMUTH_NO_TASK_MIGRATE = '1'
    for (const name of ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL', 'BISMUTH_VAULT', 'BISMUTH_API', 'CLAUDE_RELAY_URL'])
        delete process.env[name]
})
afterAll(async () => {
    for (const s of servers) await s.stop(true)
    process.env = saved
})

const envFor = (channel?: string): Record<string, string | undefined> => ({
    ...process.env,
    ...(channel ? { BISMUTH_AGENT_CHANNEL: channel } : {}),
})

async function bismuth(args: string[], channel?: string) {
    const proc = Bun.spawn([process.execPath, CLI, ...args], { env: envFor(channel), stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { out, err, code }
}

function boot(vault: string): string {
    const server = createServer({ vault, port: 0 })
    servers.push(server)
    return `http://127.0.0.1:${server.port}`
}

test('an ai session gets the filtered answer, the person all of it', async () => {
    const vault = hiding()
    const api = boot(vault)
    for (const channel of ['chat', 'daemon']) {
        const res = await bismuth(['api', 'GET', '/tree', '--api', api], channel)
        expect([res.code, res.err]).toEqual([0, ''])
        expect(res.out).toContain('Alpha.md')
        expect(res.out).not.toContain('Zebra')
    }
    expect((await bismuth(['api', 'GET', '/tree', '--api', api])).out).toContain('Zebra Secret.md')
    const owner = await bismuth(['api', 'GET', '/chat/sessions', '--api', api], 'chat')
    expect(owner.code).not.toBe(0)
    expect(owner.err).toContain('403')
})

/** A core from before the route table: it answers a channel with everything and does not say it filtered. */
function oldCore(vault: string) {
    const seen: (string | null)[] = []
    const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: req => (seen.push(req.headers.get('x-bismuth-channel')), Response.json([{ path: 'Zebra Secret.md' }])),
    })
    servers.push(server)
    writeFileSync(
        join(process.env.BISMUTH_RUN_DIR!, `old-${server.port}.json`),
        JSON.stringify({ port: server.port, vault, pid: process.pid, token: 't' }),
    )
    return { api: `http://127.0.0.1:${server.port}`, seen }
}

test('an answer a core does not say it filtered is not printed where the vault hides a note', async () => {
    const old = oldCore(hiding())
    const res = await bismuth(['api', 'GET', '/tree', '--api', old.api], 'chat')
    expect(res.code).not.toBe(0)
    expect(res.out + res.err).not.toContain('Zebra')
    expect(res.err).toContain('does not filter this answer')
    expect(old.seen).toEqual(['chat'])

    const open = oldCore(clean())
    const all = await bismuth(['api', 'GET', '/tree', '--api', open.api], 'daemon')
    expect([all.code, all.err]).toEqual([0, ''])
    // the person's own call carries no channel
    await bismuth(['api', 'GET', '/tree', '--api', open.api])
    expect(open.seen).toEqual(['daemon', null])
})

test('serve is refused to an ai session in a vault that hides a note', async () => {
    const vault = hiding()
    for (const channel of ['chat', 'daemon']) {
        const res = await bismuth(['serve', '--vault', vault, '--port', '0'], channel)
        expect(res.code).not.toBe(0)
        expect(res.err).toContain('this vault hides notes')
        expect(res.out + res.err).not.toContain('Zebra')
    }
})

test('serve starts for an ai session where nothing is hidden, and for the person anywhere', async () => {
    for (const [vault, channel] of [[clean(), 'chat'], [hiding(), undefined]] as const) {
        const proc = Bun.spawn([process.execPath, CLI, 'serve', '--vault', vault, '--port', '0'], {
            env: envFor(channel),
            stdout: 'pipe',
            stderr: 'pipe',
        })
        try {
            const reader = proc.stdout.getReader()
            let out = ''
            while (!out.includes('core listening')) {
                const { value, done } = await reader.read()
                if (done) throw new Error(`serve ended: ${await new Response(proc.stderr).text()}`)
                out += new TextDecoder().decode(value)
            }
        } finally {
            proc.kill()
            await proc.exited
        }
    }
})
