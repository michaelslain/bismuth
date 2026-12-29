// Numbers with more digits than JavaScript holds, given to and shown by the CLI.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

setDefaultTimeout(60_000) // each test starts the CLI, which is slow on a busy machine
const dir = mkdtempSync(join(tmpdir(), 'bismuth-large-numbers-'))
async function cli(...args: string[]) {
    const env: Record<string, string | undefined> = { ...process.env, BISMUTH_RUN_DIR: join(dir, 'run'), BISMUTH_HOME: join(dir, 'home') }
    for (const k of ['BISMUTH_VAULT', 'BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL']) delete env[k]
    const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), ...args], { stdout: 'pipe', stderr: 'pipe', env })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { out, err, code }
}

let bodies: string[] = []
let server: ReturnType<typeof Bun.serve>
beforeAll(() => {
    server = Bun.serve({
        port: 0,
        async fetch(req) {
            bodies.push(await req.text())
            return new Response('{"rows":[{"id":9007199254740993,"n":1.5}]}', { headers: { 'content-type': 'application/json' } })
        },
    })
})
afterAll(() => void server.stop(true))

test('api --json refuses a number core would round, and sends nothing', async () => {
    bodies = []
    const api = ['--api', `http://127.0.0.1:${server.port}`]
    const refused = await cli('api', 'POST', '/row/update', '--json', '{"note":{"id":9007199254740993}}', ...api)
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('9007199254740993 in --json is too large to keep every digit of')
    expect(bodies).toEqual([])
    const sent = await cli('api', 'POST', '/row/update', '--json', '{"note":{"id":"9007199254740993","n":3}}', ...api)
    expect(sent.code).toBe(0)
    expect(bodies).toEqual(['{"note":{"id":"9007199254740993","n":3}}'])
})

test('api prints every digit of a number in the answer', async () => {
    const res = await cli('api', 'GET', '/rows', '--api', `http://127.0.0.1:${server.port}`)
    expect(res.code).toBe(0)
    expect(res.out.replace(/\s/g, '')).toBe('{"rows":[{"id":9007199254740993,"n":1.5}]}')
})

test('row set --match finds a row by all the digits of a number', async () => {
    const vault = join(dir, 'vault')
    mkdirSync(vault)
    const file = join(vault, 'Ids.base.jsonl')
    const rows = ['{"type":"base","view":"table"}', '{"id":9007199254740992,"t":"even"}', '{"id":9007199254740993,"t":"odd"}']
    writeFileSync(file, `${rows.join('\n')}\n`)
    const set = (id: string) => cli('row', 'set', 'Ids', '--match', `id=${id}`, '--json', '{"t":"mine"}', '--vault', vault)
    expect((await set('9007199254740994')).code).toBe(1)
    expect((await set('9007199254740993')).code).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(`${rows[0]}\n${rows[1]}\n{"id":9007199254740993,"t":"mine"}\n`)
})
