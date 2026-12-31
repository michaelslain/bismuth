import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const HOOK = join(import.meta.dir, '..', 'bin', 'session-end-hook.ts')

const posted: { path: string; body: unknown }[] = []
const server = Bun.serve({
    port: 0,
    async fetch(req) {
        posted.push({ path: new URL(req.url).pathname, body: await req.json() })
        return new Response('{}')
    },
})
afterAll(() => server.stop(true))

async function endSession(reason: string) {
    posted.length = 0
    const proc = Bun.spawn([process.execPath, 'run', HOOK], {
        stdin: new Blob([JSON.stringify({ session_id: 'abcdef123456', reason })]),
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
            ...process.env,
            CLAUDE_TERMINAL_ID: 't1',
            CLAUDE_RELAY_URL: `http://localhost:${server.port}`,
        },
    })
    await proc.exited
    return [...posted]
}

describe('session end drops the session from the agents graph', () => {
    test('on exit', async () => {
        expect(await endSession('exit')).toEqual([
            { path: '/relay/session/end', body: { sessionId: 'abcdef123456' } },
        ])
    })
    test('not on clear or compact, which keep the terminal running', async () => {
        expect(await endSession('clear')).toEqual([])
        expect(await endSession('compact')).toEqual([])
    })
})
