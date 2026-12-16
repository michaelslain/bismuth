// A chat's sandboxed shell reaches the app through the sandbox's HTTP proxy, presenting the agent app
// key (cli/src/sandboxRequest.ts, cli/src/http.ts). A stand-in proxy here records what it is sent.
import { test, expect, afterAll } from 'bun:test'
import { createServer, type IncomingMessage } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proxiedFetch } from '../src/sandboxRequest'

const CLI = join(import.meta.dir, '..', 'src', 'index.ts')
const seen: { url?: string; headers: IncomingMessage['headers']; body: string }[] = []
const proxy = createServer((req, res) => {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
        seen.push({ url: req.url, headers: req.headers, body })
        res.writeHead(req.url?.includes('/vault-data') ? 401 : 200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(req.url?.includes('/ui/windows') ? [] : { ok: true, result: { tabs: [], activeTabId: null } }))
    })
})
await new Promise<void>(r => proxy.listen(0, '127.0.0.1', r))
const port = (proxy.address() as { port: number }).port
const proxyUrl = `http://user%3Aname:p%40ss@127.0.0.1:${port}`
afterAll(() => proxy.close())

test('a request goes to the proxy in absolute form with its credentials', async () => {
    const res = await proxiedFetch(new URL(proxyUrl), 'http://localhost:4999/ui/command', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"a":1}',
    })
    expect(res.status).toBe(200)
    const last = seen.at(-1)!
    expect(last.url).toBe('http://localhost:4999/ui/command')
    expect(last.headers.host).toBe('localhost:4999')
    expect(last.headers['proxy-authorization']).toBe(
        `Basic ${Buffer.from('user:name:p@ss').toString('base64')}`,
    )
    expect(last.body).toBe('{"a":1}')
})

async function cli(...args: string[]) {
    const env: Record<string, string | undefined> = {
        ...process.env,
        BISMUTH_RUN_DIR: mkdtempSync(join(tmpdir(), 'bismuth-agentkey-run-')),
        BISMUTH_API: 'http://localhost:4999',
        BISMUTH_AGENT_KEY: 'k3y',
        HTTP_PROXY: proxyUrl,
        FORCE_COLOR: undefined,
    }
    delete env.BISMUTH_VAULT
    const proc = Bun.spawn(['bun', 'run', CLI, ...args], { stdout: 'pipe', stderr: 'pipe', env })
    const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    return { out, err, code }
}

test('`bismuth app tabs` from a sandboxed shell sends the key through the proxy', async () => {
    const before = seen.length
    const r = await cli('app', 'tabs')
    expect(r.code).toBe(0)
    const sent = seen.slice(before)
    expect(sent.map(s => s.url)).toContain('http://localhost:4999/ui/command')
    for (const s of sent) {
        expect(s.headers['x-bismuth-agent-key']).toBe('k3y')
        expect(s.headers['x-bismuth-token']).toBeUndefined()
    }
})

test('a request the key does not open says what the shell can do instead', async () => {
    const r = await cli('api', 'get', '/vault-data')
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('bismuth_cli')
})
