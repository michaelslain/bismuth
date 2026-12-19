// A shell holding only the agent app key asks the app for nothing the key does not open: a best-effort
// request answers as no core at all, so the command does its work in-process as with no app running.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tryCall, usesAgentKey } from '../src/http'

const saved = { ...process.env }
const paths: string[] = []
const app = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: req => (paths.push(new URL(req.url).pathname), Response.json([])),
})
const base = `http://127.0.0.1:${app.port}`

beforeAll(() => {
    process.env.BISMUTH_RUN_DIR = mkdtempSync(join(tmpdir(), 'agent-key-run-'))
    process.env.BISMUTH_AGENT_KEY = 'k'
    delete process.env.HTTP_PROXY
    delete process.env.http_proxy
})
afterAll(() => {
    process.env = saved
    app.stop(true)
})

test('a route the key does not open is never asked, and reads as no core', async () => {
    expect(usesAgentKey(base)).toBe(true)
    expect(await tryCall(base, 'POST', '/search/semantic', { query: 'x' })).toEqual({ unreachable: true })
    expect(await tryCall(base, 'POST', '/docs/search?x=1', { query: 'x' })).toEqual({ unreachable: true })
    expect(await tryCall(base, 'GET', '/ui/windows')).toEqual({ value: [] })
    expect(await tryCall(base, 'POST', '/search/hybrid', { query: 'x' })).toEqual({ value: [] })
    expect(paths).toEqual(['/ui/windows', '/search/hybrid'])
})
