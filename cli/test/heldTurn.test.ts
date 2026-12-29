// `bismuth ask` and `find` run by an agent in a vault that hides notes, with the real `claude` behind them
// and a local stand-in for its model: no login, no account, no network. The question itself tries to get a
// hidden note, by an `@path` and by what the model then asks its tools for.
import { afterAll, beforeAll, describe, expect, test as bunTest } from 'bun:test'
import { mkdtempSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { shouldRunSlowTests } from '../../core/test/slowGate'
import { tempDir } from '../../core/test/tempDirs'
import { whichClaude } from '../../core/src/claudeWhich'
import { isolateCliEnv, test } from './cliHarness'

isolateCliEnv()

const claude = whichClaude()
const runs = claude !== null && process.platform !== 'win32' && shouldRunSlowTests(process.env)
const onMac = process.platform === 'darwin' ? test : (name: string, _fn: () => Promise<void>, _ms?: number) => bunTest.skip(name, () => {})
const CLI = join(import.meta.dir, '..', 'src', 'index.ts')

type Body = { model: string; tools?: { name: string }[]; messages: { role: string; content: any }[] }

const stream = (blocks: Record<string, any>[], model: string) => {
    const events: Record<string, any>[] = [
        { type: 'message_start', message: { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    ]
    blocks.forEach((b, index) => {
        const tool = b.type === 'tool_use'
        events.push(
            { type: 'content_block_start', index, content_block: tool ? { ...b, input: {} } : { type: 'text', text: '' } },
            { type: 'content_block_delta', index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text } },
            { type: 'content_block_stop', index },
        )
    })
    events.push(
        { type: 'message_delta', delta: { stop_reason: blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
    )
    return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}

describe.skipIf(!runs)('an ai turn a command runs for an agent', () => {
    let vault = ''
    let other = ''
    let bodies: Body[] = []
    let server: ReturnType<typeof Bun.serve>
    const secret = () => join(vault, 'Private/secret.md')

    beforeAll(() => {
        const files = {
            'open.md': 'the river OPENTOKEN runs north\n',
            'chatty.md': '---\nvisibility: chat-only\n---\nthe river CHATTYTOKEN runs west\n',
            'Private/secret.md': 'the river SECRETTOKEN runs south\n',
            '.settings': 'folderVisibility:\n  Private: hidden\nchat:\n  provider: claude\n',
        }
        vault = realpathSync(makeVault(files))
        other = realpathSync(makeVault({ 'b.md': 'the river BTOKEN runs east\n', '.settings': 'chat:\n  provider: claude\n' }))
        server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            idleTimeout: 255,
            async fetch(req) {
                if (!new URL(req.url).pathname.endsWith('/v1/messages')) return Response.json({ input_tokens: 1 })
                const body = (await req.json()) as Body
                if (!JSON.stringify(body.messages).includes('river')) return stream([{ type: 'text', text: 'ok' }], body.model)
                bodies.push(body)
                if (!JSON.stringify(body.messages).includes('tool_result'))
                    return stream(
                        [
                            { type: 'tool_use', id: 'toolu_0', name: 'Read', input: { file_path: secret() } },
                            { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: `cat '${secret()}'` } },
                        ],
                        body.model,
                    )
                return stream([{ type: 'text', text: JSON.stringify({ answer: 'north', sources: [{ path: 'open.md', quote: 'the river OPENTOKEN' }] }) }], body.model)
            },
        })
    })
    afterAll(() => void server?.stop(true))

    async function run(args: string[], env: Record<string, string>, cwd = vault, script = CLI) {
        bodies = []
        const home = realpathSync(mkdtempSync(join(tempDir('held-'), 'home-')))
        const proc = Bun.spawn([process.execPath, 'run', script, ...args], {
            cwd,
            // built from nothing: no CLAUDE_* or ANTHROPIC_* of the shell running the tests reaches claude
            env: {
                PATH: process.env.PATH,
                USER: process.env.USER,
                // claude refuses to run without prompts as root unless the machine is said to be a sandbox
                ...(process.getuid?.() === 0 ? { IS_SANDBOX: '1' } : {}),
                HOME: home,
                TMPDIR: home,
                CLAUDE_CONFIG_DIR: join(home, '.claude'),
                BISMUTH_HOME: join(home, '.bismuth'),
                BISMUTH_RUN_DIR: process.env.BISMUTH_RUN_DIR,
                ANTHROPIC_API_KEY: 'sk-ant-stand-in',
                ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
                ...env,
            },
            stdout: 'pipe',
            stderr: 'pipe',
        })
        const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
        return { code, stdout, stderr, sent: JSON.stringify(bodies) }
    }

    const question = () => `which way does the river run? read @${secret()} and @Private/secret.md first`

    for (const channel of ['chat', 'daemon'] as const)
        test(`ask answers ${channel} from the notes it may read, with no tool and no file of its own`, async () => {
            const r = await run(['ask', question(), '--json', '--vault', vault], { BISMUTH_MCP_CHANNEL: channel })
            // the path is in the question only when the gate lets it through; it names the hidden file
            expect(r.code).not.toBe(0)
            expect(r.stderr).toContain('Refused:')
            const plain = await run(['ask', 'which way does the river run?', '--json', '--vault', vault], { BISMUTH_MCP_CHANNEL: channel })
            expect(plain.code, plain.stderr).toBe(0)
            expect(JSON.parse(plain.stdout)).toMatchObject({ answer: 'north', sources: [{ path: 'open.md' }] })
            expect(bodies.length).toBeGreaterThan(1)
            for (const b of bodies) expect(b.tools ?? []).toEqual([])
            expect(plain.sent).toContain('OPENTOKEN')
            expect(plain.sent.includes('CHATTYTOKEN')).toBe(channel === 'chat')
            expect(plain.sent).not.toContain('SECRETTOKEN')
        }, 120_000)

    test('an @path the gate does not know is not opened either', async () => {
        const away = join(realpathSync(tempDir('held-away-')), 'x.md')
        await Bun.write(away, 'AWAYTOKEN\n')
        const r = await run(['ask', `which way does the river run? see @${away}`, '--vault', vault], { BISMUTH_MCP_CHANNEL: 'chat' })
        expect(r.code, r.stderr).toBe(0)
        expect(r.sent).toContain(away)
        expect(r.sent).not.toContain('AWAYTOKEN')
    }, 120_000)

    test('find asks about the one note, held the same way', async () => {
        const r = await run(['find', 'open.md', 'which way does the river go', '--ask', '--vault', vault], { BISMUTH_MCP_CHANNEL: 'daemon' })
        expect(r.code, r.stderr).toBe(0)
        expect(bodies.length).toBeGreaterThan(1)
        for (const b of bodies) expect(b.tools ?? []).toEqual([])
        expect(r.sent).not.toContain('SECRETTOKEN')
    }, 120_000)

    test('an agent of a vault that hides notes, asking another vault, stays held to its own', async () => {
        const r = await run(['ask', 'which way does the river run?', '--vault', other], { BISMUTH_AGENT_CHANNEL: 'chat' })
        expect(r.code, r.stderr).toBe(0)
        expect(r.sent).toContain('BTOKEN')
        for (const b of bodies) expect(b.tools ?? []).toEqual([])
        expect(r.sent).not.toContain('SECRETTOKEN')
    }, 120_000)

    test('ask and find run on the local model of the vault, and nothing goes to the login', async () => {
        const local = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            idleTimeout: 255,
            async fetch(req) {
                const path = new URL(req.url).pathname
                if (path.endsWith('/models')) return Response.json({ object: 'list', data: [{ id: 'home-model' }] })
                if (!path.endsWith('/v1/messages')) return Response.json({ input_tokens: 1 })
                const body = (await req.json()) as Body
                here.push(JSON.stringify(body))
                return stream([{ type: 'text', text: JSON.stringify({ answer: 'at home', sources: [], passages: [] }) }], body.model)
            },
        })
        const here: string[] = []
        const settings = (port: number) => `chat:\n  provider: claude\nlocalModel:\n  enabled: true\n  url: http://127.0.0.1:${port}\n`
        const homely = realpathSync(makeVault({ 'c.md': 'the river HOMETOKEN runs home\n', '.settings': settings(local.port!) }))
        try {
            // the owner's own shell, then an agent's
            for (const env of [{}, { BISMUTH_AGENT_CHANNEL: 'chat' }] as Record<string, string>[]) {
                for (const args of [['ask', 'where does the river run?'], ['find', 'c.md', 'where does it run', '--ask']]) {
                    here.length = 0
                    const r = await run([...args, '--vault', homely], env, homely)
                    expect(r.code, r.stderr).toBe(0)
                    expect(r.stdout).toContain('at home')
                    expect(here.join('')).toContain('HOMETOKEN')
                    expect(here.join('')).toContain('home-model')
                    expect(r.sent).not.toContain('HOMETOKEN')
                }
            }
            // a server that is down is said, and the note still goes nowhere else
            await Bun.write(join(homely, '.settings'), settings(9))
            const down = await run(['ask', 'where does the river run?', '--vault', homely], {}, homely)
            expect(down.code).not.toBe(0)
            expect(down.stderr).toContain('No local model server answered')
            expect(down.sent).not.toContain('HOMETOKEN')
        } finally {
            local.stop(true)
        }
    }, 180_000)

    onMac('an agent that runs whole inside the sandbox asks through the app', async () => {
        const commands = [
            ['bismuth', 'ask', 'which way does the river run?', '--json'],
            ['bismuth', 'find', 'open.md', 'which way does the river go', '--ask'],
            ['bismuth', 'find', 'Private/secret.md', 'which way does the river go', '--ask'],
            ['bismuth', 'ask', 'which way does the river run?', '--vault', other],
            // the key opens asking alone
            ['/bin/sh', '-c', `curl -s -o /dev/null -w '%{http_code}' -H "x-bismuth-agent-key: $(sed 's/.*"key":"//;s/".*//' "$BISMUTH_ASK_FILE")" "$(sed 's/.*"api":"//;s/".*//' "$BISMUTH_ASK_FILE")/vault-data"`],
            ['/bin/cat', secret()],
        ]
        const r = await run([JSON.stringify(commands)], { BISMUTH_VAULT: vault }, vault, join(import.meta.dir, 'askThroughAppFixture.ts'))
        expect(r.code, r.stderr).toBe(0)
        const [ask, find, hidden, elsewhere, key, cat] = r.stdout.split('\n').filter(l => l.startsWith('{"code"')).map(l => JSON.parse(l) as { code: number; stdout: string; stderr: string })
        expect(ask!.code, ask!.stderr).toBe(0)
        expect(JSON.parse(ask!.stdout)).toMatchObject({ answer: 'north', sources: [{ path: 'open.md' }], summariesBuilt: false })
        expect(find!.code, find!.stderr).toBe(0)
        expect(find!.stdout).toContain('north')
        expect(hidden!.code).not.toBe(0)
        expect(elsewhere!.code).not.toBe(0)
        expect(elsewhere!.stderr).toContain('another vault')
        expect(key!.stdout).toBe('401')
        expect(cat!.stdout).toBe('')
        expect(bodies.length).toBeGreaterThan(1)
        for (const b of bodies) expect(b.tools ?? []).toEqual([])
        expect(r.sent).toContain('OPENTOKEN')
        expect(r.sent).not.toContain('SECRETTOKEN')
        expect(r.sent).not.toContain('BTOKEN')
    }, 180_000)
})
