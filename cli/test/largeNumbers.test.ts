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

test('rows, base read and base render print every digit, and a date a formula makes', async () => {
    const vault = join(dir, 'print')
    mkdirSync(vault)
    writeFileSync(join(vault, 'Lines.base.jsonl'), '{"type":"base","view":"table"}\n{"id":9007199254740993,"in":{"ids":[1,9007199254740995]}}\n')
    writeFileSync(join(vault, 'List.md'), '---\ntype: base\nview: table\n---\n\n- id: 9007199254740993\n')
    writeFileSync(join(vault, 'Pipes.md'), '---\ntype: base\nview: table\n---\n\n| id | t |\n| --- | --- |\n| 9007199254740993 | a |\n')
    writeFileSync(join(vault, 'Post.md'), '---\npost: 9007199254740993\n---\n')
    const runs = [
        ...['Lines', 'List', 'Pipes'].flatMap(b => [['rows', '--of', `[[${b}]]`], ['base', 'read', b], ['base', 'render', b]]),
        ['rows', '--where', 'post > 1'],
    ]
    const outs = await Promise.all(runs.map(run => cli(...run, '--vault', vault)))
    for (const [i, { out, code }] of outs.entries()) {
        expect([runs[i], code, out.includes('9007199254740993'), out.includes('9007199254740992')]).toEqual([runs[i], 0, true, false])
        expect(() => JSON.parse(out)).not.toThrow()
    }
    expect(outs[0].out).toContain('[1,9007199254740995]')
}, 60_000)

test('row update takes a row as it was printed, and refuses a number the row does not hold', async () => {
    const vault = mkdtempSync(join(dir, 'printed-'))
    const file = join(vault, 'r.base.jsonl')
    const text = '{"type":"base","view":"table"}\n{"id":9007199254740993,"in":[9007199254740995],"t":"x"}\n'
    writeFileSync(file, text)
    const update = (json: string) => cli('row', 'update', 'r', '0', '--json', json, '--vault', vault)
    const refused = await update('{"id":9007199254740997,"in":[9007199254740995],"t":"y"}')
    expect([refused.code, refused.err]).toEqual([1, expect.stringContaining('9007199254740997 in --json is too large')])
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect((await update('{"id":9007199254740993,"in":[9007199254740995],"t":"y"}')).code).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(text.replace('"x"', '"y"'))
    // tagged, in a markdown base
    const md = join(vault, 'm.md')
    writeFileSync(md, '---\ntype: base\nview: table\n---\n- { id: !!int 9007199254740993, t: x }\n')
    expect((await cli('row', 'update', 'm.md', '0', '--json', '{"id":9007199254740993,"t":"y"}', '--vault', vault)).code).toBe(0)
    expect(readFileSync(md, 'utf8')).toContain('9007199254740993')
})
