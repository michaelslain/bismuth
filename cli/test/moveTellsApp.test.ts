import { test, expect, beforeEach, afterEach } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeVault } from '../../core/test/helpers'

const REPO_ROOT = join(import.meta.dir, '..', '..')

// A stand-in for a running app on the vault: one window, every command recorded, and the file
// checked at the moment the window hears of the move.
function fakeApp(vault: string, reply: unknown = { ok: true }) {
    const calls: { action: string; args: any; windowId: string; existedThen: boolean }[] = []
    const server = Bun.serve({
        port: 0,
        fetch: async req => {
            const path = new URL(req.url).pathname
            if (req.method === 'GET' && path === '/ui/windows')
                return Response.json([{ id: 'w1', label: 'main', activeTabId: null, tabCount: 1 }])
            if (req.method === 'POST' && path === '/ui/command') {
                const body = (await req.json()) as { action: string; args: any; windowId: string }
                calls.push({ ...body, existedThen: existsSync(join(vault, body.args.from)) })
                return Response.json(reply)
            }
            return new Response('not found', { status: 404 })
        },
    })
    return { port: server.port!, calls, stop: () => server.stop(true) }
}

let runDir: string
beforeEach(() => {
    runDir = mkdtempSync(join(tmpdir(), 'bismuth-move-run-'))
})
afterEach(() => rmSync(runDir, { recursive: true, force: true }))

async function move(vault: string, ...args: string[]) {
    const env: Record<string, string | undefined> = { ...process.env, BISMUTH_RUN_DIR: runDir, BROWSER: 'none' }
    for (const k of ['BISMUTH_API', 'CLAUDE_RELAY_URL', 'BISMUTH_VAULT', 'BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL'])
        delete env[k]
    const proc = Bun.spawn(['bun', 'run', join(REPO_ROOT, 'cli/src/index.ts'), 'move', ...args, '--vault', vault], {
        cwd: REPO_ROOT,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
    })
    return proc.exited
}

const record = (vault: string, port: number) =>
    writeFileSync(join(runDir, 'rec.json'), JSON.stringify({ port, vault, pid: process.pid }))

test('`bismuth move` tells the app on its vault before the file moves', async () => {
    const vault = makeVault({ 'a.md': '# A\n' })
    const app = fakeApp(vault)
    try {
        record(vault, app.port)
        expect(await move(vault, 'a.md', 'sub/b.md')).toBe(0)
        expect(app.calls).toEqual([
            { windowId: 'w1', action: 'path-moved', args: { from: 'a.md', to: 'sub/b.md' }, existedThen: true },
        ])
        expect(existsSync(join(vault, 'sub/b.md'))).toBe(true)
    } finally {
        app.stop()
    }
}, 30_000)

test('a move that cannot happen fails before the app hears of it', async () => {
    const vault = makeVault({ 'a.md': '# A\n', 'b.md': '# B\n' })
    const app = fakeApp(vault)
    try {
        record(vault, app.port)
        expect(await move(vault, 'a.md', 'b.md')).not.toBe(0)
        expect(await move(vault, 'missing.md', 'c.md')).not.toBe(0)
        expect(app.calls).toEqual([])
        expect(existsSync(join(vault, 'a.md'))).toBe(true)
        expect(existsSync(join(vault, 'b.md'))).toBe(true)
    } finally {
        app.stop()
    }
}, 30_000)

test('the app hears the paths the move acts on, however they were spelled', async () => {
    const vault = makeVault({ 'a.md': '# A\n' })
    const app = fakeApp(vault)
    try {
        record(vault, app.port)
        expect(await move(vault, join(vault, 'a.md'), './sub/../c.md')).toBe(0)
        expect(app.calls.map(c => c.args)).toEqual([{ from: 'a.md', to: 'c.md' }])
        expect(existsSync(join(vault, 'c.md'))).toBe(true)
    } finally {
        app.stop()
    }
}, 30_000)

test('an app on another vault hears nothing, and the move still happens', async () => {
    const vault = makeVault({ 'a.md': '# A\n' })
    const other = makeVault({})
    const app = fakeApp(other)
    try {
        record(other, app.port)
        expect(await move(vault, 'a.md', 'c.md')).toBe(0)
        expect(app.calls).toEqual([])
        expect(existsSync(join(vault, 'c.md'))).toBe(true)
    } finally {
        app.stop()
    }
}, 30_000)
