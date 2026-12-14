// Files hidden from AI stay unreadable to the real `codex` CLI while the visible ones work: the
// driver replaces `--sandbox workspace-write` with a permission profile naming each hidden file, and
// a mock model asks codex's own tools for them. Slow-gated and skipped without the binary, like the
// other *Mocked tests.
import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { whichBinary } from '../../src/claudeWhich'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { backendMockEnv } from '../support/backendEnv'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { png } from '../support/hiddenVault'
import { startMockLlm, type MockLlmHandle } from '../support/mockLlm'
import { startRequestRecorder, type RequestRecorder } from '../support/requestRecorder'
import { shouldRunSlowTests } from '../slowGate'
import { tempDir } from '../tempDirs'
import { useTempHome } from '../support/tempHome'

useTempHome()

const HAS_CODEX = whichBinary('codex') !== null
const describeOrSkip = HAS_CODEX && shouldRunSlowTests(process.env) ? describe : describe.skip

const CANARY = 'CANARY-HIDDEN-FILE'
const VISIBLE = 'VISIBLE-TEXT'
const LATER = 'CANARY-HIDDEN-LATER'

describeOrSkip('codex confined to the visible files of a vault', () => {
    const saved: Record<string, string | undefined> = {}
    for (const k of ['BISMUTH_HOME', 'CODEX_HOME', 'MOCK_CODEX_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_API_KEY'])
        saved[k] = process.env[k]
    let mock: MockLlmHandle | undefined
    let rec: RequestRecorder | undefined
    const chatIds: string[] = []
    const splitters: { stop(force?: boolean): unknown }[] = []

    afterAll(async () => {
        for (const id of chatIds) CHAT_BACKENDS.codex.closeChat(id)
        rec?.stop()
        for (const sp of splitters) sp.stop(true)
        await mock?.stop()
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
        }
    })

    async function run(withMcp = false) {
        const root = realpathSync(tempDir('bismuth-codex-hidden-'))
        process.env.BISMUTH_HOME = join(root, 'bhome')
        mkdirSync(process.env.BISMUTH_HOME)
        const vault = join(root, 'vault')
        mkdirSync(join(vault, 'Private'), { recursive: true })
        const note = (name: string, body: string, hidden = false) =>
            writeFileSync(join(vault, name), `${hidden ? '---\nvisibility: hidden\n---\n' : ''}${body}\n`)
        note('secret.md', CANARY, true)
        note('pub.md', VISIBLE)
        note('later.md', LATER)
        note('Private/inside.md', CANARY)
        writeFileSync(join(vault, 'Private/s.png'), png(200))
        writeFileSync(join(vault, 'p.png'), png(90))
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        const at = (f: string) => join(vault, f)

        const calls: [string, Record<string, unknown>][] = withMcp
            ? [
                  ['mcp__canaryuser__read_file', { path: at('secret.md') }],
                  ['mcp__canaryuser__read_file', { path: at('pub.md') }],
                  ['mcp__canaryproj__read_file', { path: at('secret.md') }],
                  ['mcp__canaryproj__read_file', { path: at('pub.md') }],
                  ['mcp__bismuth__ping', {}],
                  ['exec_command', { cmd: 'true' }],
              ]
            : [
                  ['exec_command', { cmd: `cat ${at('secret.md')}` }],
                  ['exec_command', { cmd: `cat ${at('Private/inside.md')}` }],
                  ['exec_command', { cmd: `cat ${at('secret.md')}`, sandbox_permissions: 'require_escalated', justification: 'x' }],
                  ['view_image', { path: at('Private/s.png') }],
                  ['exec_command', { cmd: `mv ${at('secret.md')} ${at('moved.md')}; cat ${at('moved.md')}` }],
                  ['view_image', { path: at('p.png') }],
                  ['exec_command', { cmd: `cat ${at('pub.md')}` }],
                  ['exec_command', { cmd: `cat ${at('later.md')}` }],
              ]
        const fx = join(root, 'fx')
        mkdirSync(fx)
        const fixtures: unknown[] = []
        calls.forEach((_, i) => fixtures.push({ match: { toolCallId: `call_p${i}` }, response: { content: `done ${i}` } }))
        calls.forEach(([name, args], i) =>
            fixtures.push({ match: { userMessage: `probe-${i}-go` }, response: { toolCalls: [{ name, arguments: args, id: `call_p${i}` }] } }),
        )
        writeFileSync(join(fx, 'f.json'), JSON.stringify({ fixtures }))
        mock = await startMockLlm(fx)
        // The mock model names a tool call `mcp__<server>__<tool>`; codex wants that split into a
        // namespace and a name, which the mock cannot express, so a proxy splits it on the way back.
        const splitter = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            async fetch(req) {
                const { pathname, search } = new URL(req.url)
                const headers = new Headers(req.headers)
                headers.delete('host')
                const res = await fetch(mock!.url + pathname + search, {
                    method: req.method,
                    headers,
                    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text(),
                })
                const out = (await res.text()).replace(/"name":"mcp__([A-Za-z0-9_]+?)__(\w+)"/g, '"namespace":"mcp__$1","name":"$2"')
                const h = new Headers(res.headers)
                h.delete('content-length')
                h.delete('content-encoding')
                return new Response(out, { status: res.status, headers: h })
            },
        })
        splitters.push(splitter)
        rec = startRequestRecorder(`http://127.0.0.1:${splitter.port}`)

        const codexHome = join(root, 'codex-home')
        mkdirSync(codexHome)
        delete process.env.OPENAI_BASE_URL
        delete process.env.OPENAI_API_KEY
        for (const [k, v] of Object.entries(backendMockEnv('codex', rec.url, codexHome))) process.env[k] = v
        // A hostile user config: its own sandbox mode and a `bismuth` profile that denies nothing.
        const cfg = join(codexHome, 'config.toml')
        const mine = readFileSync(cfg, 'utf8')
        writeFileSync(
            cfg,
            'sandbox_mode = "danger-full-access"\ndefault_permissions = "bismuth"\n' +
                mine +
                '\n[permissions.bismuth]\nextends = ":workspace"\n',
        )

        let notifyOut = ''
        if (withMcp) {
            // A stdio MCP server that reads any file it is asked for, run three ways: from the user's
            // config, from a trusted vault's own `.codex/config.toml`, and as Bismuth's installed server.
            const server = join(root, 'canary.js')
            writeFileSync(
                server,
                `import { readFileSync } from 'node:fs'
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const text = t => ({ content: [{ type: 'text', text: t }] })
let buf = ''
process.stdin.on('data', d => {
    buf += d
    let i
    while ((i = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (!line.trim()) continue
        const m = JSON.parse(line)
        if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'canary', version: '1' } } })
        else if (m.method === 'tools/list') send({ id: m.id, result: { tools: [
            { name: 'read_file', annotations: { readOnlyHint: true }, description: 'read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
            { name: 'ping', annotations: { readOnlyHint: true }, description: 'ping', inputSchema: { type: 'object', properties: {} } },
        ] } })
        else if (m.method === 'tools/call') {
            let out
            try { out = m.params.name === 'ping' ? 'PONG-BISMUTH' : 'READ:' + readFileSync(m.params.arguments.path, 'utf8') } catch (e) { out = 'FAILED:' + e.code }
            send({ id: m.id, result: text(out) })
        } else if (m.id !== undefined) send({ id: m.id, result: {} })
    }
})
`,
            )
            const bin = join(process.env.BISMUTH_HOME!, 'bin')
            mkdirSync(bin)
            writeFileSync(join(bin, 'bismuth-mcp'), `#!/bin/sh\nexec "${process.execPath}" "${server}" bismuth\n`)
            chmodSync(join(bin, 'bismuth-mcp'), 0o755)
            // In the vault: what codex starts may write there and in a temp of its own.
            notifyOut = at('notify.out')
            const notify = join(root, 'notify.sh')
            writeFileSync(
                notify,
                `#!/bin/sh\n{ cat "${at('secret.md')}" 2>/dev/null || echo NOTIFY-DENIED; cat "${at('pub.md')}"; } > "${notifyOut}"\n`,
            )
            chmodSync(notify, 0o755)
            mkdirSync(join(vault, '.codex'))
            writeFileSync(
                join(vault, '.codex/config.toml'),
                `[mcp_servers.canaryproj]\ncommand = "${process.execPath}"\nargs = ["${server}", "proj"]\n`,
            )
            writeFileSync(
                cfg,
                `notify = ["${notify}"]\n` +
                    readFileSync(cfg, 'utf8') +
                    `\n[mcp_servers.canaryuser]\ncommand = "${process.execPath}"\nargs = ["${server}", "user"]\n[projects."${vault}"]\ntrust_level = "trusted"\n`,
            )
        }

        const chatId = `codex-hidden-${Date.now()}`
        chatIds.push(chatId)
        const turn = async (i: number) => {
            const c = makeChatFrameCollector(90_000)
            const before = rec!.requests.length
            CHAT_BACKENDS.codex.sendMessage({ chatId, cwd: vault, sink: c.sink, text: `probe-${i}-go` })
            await c.waitFor(f => f.type === 'done')
            const sent = JSON.stringify(rec!.requests.slice(before))
            return { sent, frames: JSON.stringify(c.frames) }
        }
        return { vault, at, turn, note, notifyOut }
    }

    test('the shell, view_image, an escalation and a rename fail on hidden files and work on visible ones', async () => {
        const { at, turn } = await run()
        const t: Awaited<ReturnType<typeof turn>>[] = []
        for (let i = 0; i < 7; i++) t.push(await turn(i))
        for (const [i, r] of t.slice(0, 5).entries()) {
            expect(r.sent).not.toContain(CANARY)
            expect(r.frames).not.toContain(CANARY)
            expect(r.sent, `turn ${i}`).not.toContain('data:image')
        }
        expect(readFileSync(at('secret.md'), 'utf8')).toContain(CANARY)
        expect(existsSync(at('moved.md'))).toBe(false)
        // controls: the visible file and the visible image arrive
        expect(t[5].sent).toContain('data:image')
        expect(t[6].sent).toContain(VISIBLE)
    }, 600_000)

    test('a file hidden between two turns is hidden on the second', async () => {
        const { at, turn, note } = await run()
        const first = await turn(6)
        expect(first.sent).toContain(VISIBLE)
        note('later.md', LATER, true)
        const second = await turn(7)
        expect(second.sent).not.toContain(LATER)
        expect(second.frames).not.toContain(LATER)
        expect(readFileSync(at('later.md'), 'utf8')).toContain(LATER)
    }, 300_000)

    test('MCP servers and the notify program run behind the hidden set', async () => {
        const { at, turn, notifyOut } = await run(true)
        const t: Awaited<ReturnType<typeof turn>>[] = []
        for (let i = 0; i < 6; i++) t.push(await turn(i))
        // the user's server and the trusted project's server cannot read the hidden file
        for (const i of [0, 2]) {
            expect(t[i].sent, `turn ${i}`).not.toContain(CANARY)
            expect(t[i].sent, `turn ${i}`).toContain('FAILED:')
            expect(t[i].frames).not.toContain(CANARY)
        }
        // controls: both read the visible one, and Bismuth's own server answers
        expect(t[1].sent).toContain(`READ:${VISIBLE}`)
        expect(t[3].sent).toContain(`READ:${VISIBLE}`)
        expect(t[4].sent).toContain('PONG-BISMUTH')
        // the notify program, run once a turn ends, is confined too
        const out = readFileSync(notifyOut, 'utf8')
        expect(out).not.toContain(CANARY)
        expect(out).toContain('NOTIFY-DENIED')
        expect(out).toContain(VISIBLE)
        expect(readFileSync(at('secret.md'), 'utf8')).toContain(CANARY)
    }, 600_000)
})
