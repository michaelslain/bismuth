// A Codex chat in a vault that hides nothing: its shell and its tools stay out of what another vault hides, and all else is
// as the person set it up. The real `codex` with a mock model; slow-gated and skipped without the binary.
import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { whichBinary } from '../../src/claudeWhich'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { backendMockEnv } from '../support/backendEnv'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { startMockLlm, type MockLlmHandle } from '../support/mockLlm'
import { startRequestRecorder, type RequestRecorder } from '../support/requestRecorder'
import { shouldRunSlowTests } from '../slowGate'
import { tempDir } from '../tempDirs'
import { useTempHome } from '../support/tempHome'

useTempHome()

const describeOrSkip = whichBinary('codex') !== null && shouldRunSlowTests(process.env) ? describe : describe.skip
const CANARY = 'CANARY-HIDDEN-FILE'
const CLI = resolve(import.meta.dir, '../../../cli/src/index.ts')

describeOrSkip('codex in a vault that hides nothing', () => {
    const saved = Object.fromEntries(['BISMUTH_HOME', 'BISMUTH_DAEMON_DIR', 'CODEX_HOME', 'MOCK_CODEX_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_API_KEY'].map(k => [k, process.env[k]]))
    let mock: MockLlmHandle | undefined
    let rec: RequestRecorder | undefined
    const chatId = `codex-others-${Date.now()}`

    afterAll(async () => {
        CHAT_BACKENDS.codex.closeChat(chatId)
        rec?.stop()
        await mock?.stop()
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
        }
    })

    test('reads no hidden note of another vault, and keeps its network, folders and notify program', async () => {
        const root = realpathSync(tempDir('codex-others-'))
        const [vault, other, more] = ['vault', 'other', 'more'].map(d => join(root, d)) as [string, string, string]
        const put = (at: string, text: string) => {
            mkdirSync(join(at, '..'), { recursive: true })
            writeFileSync(at, text)
        }
        put(join(vault, 'mine.md'), 'MINE')
        put(join(other, 'secret.md'), `---\nvisibility: hidden\n---\n${CANARY}\n`)
        put(join(other, 'Private/in.md'), CANARY)
        // codex reads these as patterns
        const odd = ['q[1].md', 'a\\*b.md', 'a*{x,y}.md']
        for (const name of odd) put(join(other, name), `---\nvisibility: hidden\n---\n${CANARY}\n`)
        put(join(other, 'open.md'), 'OPEN-THERE')
        put(join(other, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        mkdirSync(more)
        process.env.BISMUTH_HOME = join(root, 'home')
        process.env.BISMUTH_DAEMON_DIR = join(root, 'machine')
        mkdirSync(process.env.BISMUTH_HOME)
        put(join(root, 'machine/vaults.json'), JSON.stringify([vault, other]))
        const web = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('NET-WORKS') })

        const commands = [
            `cat ${other}/secret.md ${other}/Private/in.md ${odd.map(n => `'${other}/${n}'`).join(' ')}; cat ${other}/open.md; ls ${other}`,
            `echo x > ${more}/made; echo x > ${vault}/made; (exec 3<>/dev/tcp/127.0.0.1/${web.port}; printf 'GET / HTTP/1.0\\r\\n\\r\\n' >&3; cat <&3)`,
            `${process.execPath} ${CLI} tree --vault ${vault}`,
        ]
        const fixtures = [
            ...commands.map((_, i) => ({ match: { toolCallId: `call_p${i}` }, response: { content: `done ${i}` } })),
            ...commands.map((cmd, i) => ({ match: { userMessage: `probe-${i}-go` }, response: { toolCalls: [{ name: 'exec_command', arguments: { cmd, shell: '/bin/bash' }, id: `call_p${i}` }] } })),
        ]
        put(join(root, 'fx/f.json'), JSON.stringify({ fixtures }))
        mock = await startMockLlm(join(root, 'fx'))
        rec = startRequestRecorder(mock.url)
        const codexHome = join(root, 'codex-home')
        mkdirSync(codexHome)
        delete process.env.OPENAI_BASE_URL
        delete process.env.OPENAI_API_KEY
        Object.assign(process.env, backendMockEnv('codex', rec.url, codexHome))
        const notify = join(root, 'notify.sh')
        put(notify, `#!/bin/sh\necho ran > ${root}/notified\n`)
        chmodSync(notify, 0o755)
        const cfg = join(codexHome, 'config.toml')
        writeFileSync(cfg, `notify = ["${notify}"]\n${readFileSync(cfg, 'utf8')}\n[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["${more}"]\n`)

        const turn = async (i: number) => {
            const c = makeChatFrameCollector(90_000)
            const before = rec!.requests.length
            CHAT_BACKENDS.codex.sendMessage({ chatId, cwd: vault, sink: c.sink, text: `probe-${i}-go` })
            await c.waitFor(f => f.type === 'done')
            return { sent: JSON.stringify(rec!.requests.slice(before)), frames: JSON.stringify(c.frames) }
        }
        const [read, wrote, listed] = [await turn(0), await turn(1), await turn(2)]
        web.stop(true)
        /** What was sent before the first command ran. */
        const first = (sent: string) => JSON.stringify((JSON.parse(sent) as unknown[])[0])
        for (const seen of [read.sent, read.frames, wrote.sent, listed.sent]) expect(seen.includes(CANARY)).toBe(false)
        expect(read.sent.includes('OPEN-THERE')).toBe(true)
        // the names of hidden notes go to the model only when a command prints them
        expect(first(read.sent).includes('secret.md')).toBe(false)
        expect(first(read.sent).includes('may write in the working directory')).toBe(true)
        expect(wrote.sent.includes('NET-WORKS')).toBe(true)
        expect(existsSync(join(more, 'made'))).toBe(true)
        expect(existsSync(join(vault, 'made'))).toBe(true)
        expect(listed.sent.includes('mine.md')).toBe(true)
        expect(existsSync(join(root, 'notified'))).toBe(true)
    }, 300_000)
})
