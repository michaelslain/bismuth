// opencode 1 in server mode: a Stop that lands while the turn's system parts are still being built
// sends neither session.prompt nor session.command. The stand-in server speaks the v1 routes with an
// empty answer and logs every message POST.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import * as oc from '../../src/chatProviders/opencode/opencode'
import { stopAllOpencodeServers } from '../../src/chatProviders/opencode/opencodeServer'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'

useSpawnBudget()

// Plain node, because on Windows the driver starts an npm-shaped `opencode.cmd` shim's script under node.
const SERVER = (log: string) => `const { appendFileSync } = require('node:fs')
const http = require('node:http')
const command = process.argv[2]
if (command === '--version') console.log('1.4.0')
// every other command, such as \`auth list\`, ends at once
if (command === 'serve') {
    const server = http.createServer(async (req, res) => {
        const path = new URL(req.url, 'http://x').pathname
        const json = body => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
        let body = ''
        for await (const part of req) body += part
        if (req.method === 'POST') appendFileSync(${JSON.stringify(log)}, Date.now() + ' ' + path + ' ' + body + '\\n')
        if (path === '/event') {
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.write('data: {"type":"server.connected","properties":{}}\\n\\n')
        } else if (path === '/session' && req.method === 'POST') json({ id: 'ses_stub', title: '' })
        else if (/\\/message$/.test(path) && req.method === 'POST') json({ info: {}, parts: [] })
        else if (path.startsWith('/session/ses_stub') && req.method === 'GET') json({ id: 'ses_stub', title: '' })
        else json([])
    })
    server.listen(0, '127.0.0.1', () => console.log('opencode server listening on http://127.0.0.1:' + server.address().port))
}
`

let dir = ''
let savedPath: string | undefined
let logFile = ''

beforeAll(() => {
    dir = realpathSync(tempDir('bismuth-oc-v1-stop-'))
    logFile = join(dir, 'posts.log')
    writeFileSync(logFile, '')
    const script = join(dir, 'opencode.js')
    writeFileSync(script, SERVER(logFile))
    if (process.platform === 'win32') writeFileSync(join(dir, 'opencode.cmd'), '@node "%~dp0\\opencode.js" %*\r\n')
    else {
        const stub = join(dir, 'opencode')
        writeFileSync(stub, `#!/bin/bash\nexec bun run ${JSON.stringify(script)} "$@"\n`)
        chmodSync(stub, 0o755)
    }
    savedPath = process.env.PATH
    process.env.PATH = `${dir}${delimiter}${savedPath ?? ''}`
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
