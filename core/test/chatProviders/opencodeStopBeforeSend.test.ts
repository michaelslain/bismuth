// opencode 1 in server mode: a Stop that lands while the turn's system parts are still being built
// sends neither session.prompt nor session.command. The stand-in server speaks the v1 routes with an
// empty answer and logs every message POST.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as oc from '../../src/chatProviders/opencode/opencode'
import { stopAllOpencodeServers } from '../../src/chatProviders/opencode/opencodeServer'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'

useSpawnBudget()

const SERVER = `
import { appendFileSync } from 'node:fs'
const log = process.env.FAKE_LOG
if (process.argv[2] === '--version') console.log('1.4.0')
// every other command, such as \`auth list\`, ends at once
if (process.argv[2] !== 'serve') process.exit(0)
const enc = new TextEncoder()
const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
        const path = new URL(req.url).pathname
        if (req.method === 'POST') appendFileSync(log, Date.now() + ' ' + path + ' ' + (await req.text()) + '\\n')
        if (path === '/event')
            return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('data: {"type":"server.connected","properties":{}}\\n\\n')) } }), { headers: { 'content-type': 'text/event-stream' } })
        if (path === '/session' && req.method === 'POST') return Response.json({ id: 'ses_stub', title: '' })
        if (/\\/message$/.test(path) && req.method === 'POST') return Response.json({ info: {}, parts: [] })
        if (path.startsWith('/session/ses_stub') && req.method === 'GET') return Response.json({ id: 'ses_stub', title: '' })
        return Response.json([])
    },
})
console.log('opencode server listening on http://127.0.0.1:' + server.port)
`

let dir = ''
let savedPath: string | undefined
let logFile = ''

beforeAll(() => {
    dir = realpathSync(tempDir('bismuth-oc-v1-stop-'))
    logFile = join(dir, 'posts.log')
    writeFileSync(logFile, '')
    writeFileSync(join(dir, 'server.ts'), SERVER)
    const stub = join(dir, 'opencode')
    writeFileSync(
        stub,
        `#!/bin/bash\nexport FAKE_LOG=${JSON.stringify(logFile)}\nexec bun run ${JSON.stringify(join(dir, 'server.ts'))} "$@"\n`,
    )
    chmodSync(stub, 0o755)
    savedPath = process.env.PATH
    process.env.PATH = `${dir}:${savedPath ?? ''}`
})

afterAll(() => {
    oc.resetOpencode()
    stopAllOpencodeServers()
    process.env.PATH = savedPath
    rmSync(dir, { recursive: true, force: true })
})

const posts = () => readFileSync(logFile, 'utf8')

describe('opencode 1: Stop before the prompt is sent', () => {
    test('a Stop at any point while the turn starts sends nothing', async () => {
        const vault = realpathSync(tempDir('bismuth-oc-v1-stop-vault-'))
        // A vault with many notes makes the hidden-set work the turn does before sending take a while.
        for (let i = 0; i < 3000; i++) writeFileSync(join(vault, `n${i}.md`), `note ${i}\n`)
        const c = makeChatFrameCollector(30_000)
        oc.openSession('v1-stop', vault, c.sink)
        await c.waitFor(f => f.type === 'session' || f.type === 'models' || f.type === 'manifest')
        // Control: an unstopped turn does reach the server.
        oc.sendMessage('v1-stop', 'CONTROL-TURN', vault, c.sink)
        await c.waitFor(f => f.type === 'done')
        expect(posts()).toContain('CONTROL-TURN')

        // The window between the turn starting and the prompt going out is a few milliseconds wide:
        // sweep the delay between send and Stop across it. A message that arrives at the server after
        // the Stop was pressed (a margin allows for a request already on the wire) is a send after Stop.
        let n = 1
        for (const delay of [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50]) {
            const text = `STOPPED-${delay}`
            oc.sendMessage('v1-stop', text, vault, c.sink)
            if (delay) await Bun.sleep(delay)
            else await Promise.resolve()
            const stoppedAt = Date.now()
            oc.abortTurn('v1-stop')
            n += 1
            await c.waitFor(f => f.type === 'done' && c.frames.filter(g => g.type === 'done').length === n)
            const late = posts()
                .split('\n')
                .filter(l => l.includes(text))
                .map(l => Number(l.split(' ')[0]))
                .filter(at => at > stoppedAt + 3)
            expect(late, text).toEqual([])
        }
        expect(c.frames.filter(f => f.type === 'error').length).toBe(0)
        oc.closeChat('v1-stop')
    }, 60_000)
})
