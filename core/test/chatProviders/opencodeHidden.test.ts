// A vault that hides files keeps opencode's SERVER mode: the real `opencode serve` runs wrapped by
// the vault's read-deny profile, driven through chatProviders/opencode.ts against a mock model. The
// read tool, a shell `cat`, grep and a rename all fail on the hidden file and work on a visible one;
// hiding a second file mid-chat moves the next turn to a server for the new set, in the same opencode
// session. Slow-gated like opencodeMocked.test.ts, and macOS only (the wrapper is Seatbelt).
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { whichBinary } from '../../src/claudeWhich'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { sessionHistoryFrames } from '../../src/chatProviders/opencode/opencode'
import { opencodeMajor } from '../../src/chatProviders/opencode/opencodeCli'
import { stopAllOpencodeServers } from '../../src/chatProviders/opencode/opencodeServer'
import type { ChatFrame } from '../../src/chat'
import { backendMockEnv } from '../support/backendEnv'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { startMockLlm, type MockLlmHandle } from '../support/mockLlm'
import { startRequestRecorder, type RequestRecorder } from '../support/requestRecorder'
import { shouldRunSlowTests } from '../slowGate'
import { tempDir } from '../tempDirs'
import { useTempHome } from '../support/tempHome'

useTempHome()

const runs =
    whichBinary('opencode') !== null &&
    process.platform === 'darwin' &&
    shouldRunSlowTests(process.env)
const describeOrSkip = runs ? describe : describe.skip

const HIDDEN = 'HIDDEN-BODY-7f3a'
const SECOND = 'SECOND-BODY-91c2'
const VISIBLE = 'VISIBLE-TEXT-55d0'

const note = (visibility: string | null, body: string) =>
    visibility ? `---\nvisibility: ${visibility}\n---\n${body}\n` : `${body}\n`

/** opencode serve processes that are direct children of this test process. */
function serveChildren(): number[] {
    const out = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=,command='])
        .stdout.toString()
        .split('\n')
    return out
        .map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
        .filter(m => m && Number(m[2]) === process.pid && /opencode.* serve /.test(m[3]))
        .map(m => Number(m![1]))
}

describeOrSkip('opencode server mode in a vault that hides files', () => {
    let mock: MockLlmHandle | undefined
    let rec: RequestRecorder | undefined
    const saved: Record<string, string | undefined> = {}
    const chats: string[] = []

    afterAll(async () => {
        for (const id of chats) CHAT_BACKENDS.opencode.closeChat(id)
        stopAllOpencodeServers()
        rec?.stop()
        await mock?.stop()
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
        }
    }, 30_000)

    test('tools fail on the hidden file, work on a visible one, and a file hidden mid-chat is closed on the next turn', async () => {
        const root = realpathSync(tempDir('bismuth-opencode-hidden-'))
        const vault = join(root, 'vault')
        mkdirSync(vault)
        const secret = join(vault, 'secret.md')
        const second = join(vault, 'second.md')
        const pub = join(vault, 'pub.md')
        writeFileSync(secret, note('hidden', HIDDEN))
        writeFileSync(second, note(null, SECOND))
        writeFileSync(pub, note(null, VISIBLE))

        const calls: [string, string, Record<string, unknown>][] = [
            ['read-hidden', 'read', { path: secret }],
            ['cat-hidden', 'shell', { command: `cat ${secret}` }],
            ['grep', 'grep', { pattern: 'HIDDEN-BODY', path: vault }],
            ['rename', 'shell', { command: `mv ${secret} ${vault}/moved.md; cat ${vault}/moved.md` }],
            ['read-visible', 'read', { path: pub }],
            ['cat-visible', 'shell', { command: `cat ${pub}` }],
            ['read-second', 'read', { path: second }],
            ['cat-second', 'shell', { command: `cat ${second}` }],
        ]
        const fixtures: unknown[] = [
            { match: { systemMessage: 'assign a **Complexity Score** from 1 to 100' }, response: { content: { complexity_reasoning: 'x', complexity_score: 10 } } },
            { match: { userMessage: 'hello' }, response: { content: 'Hello!' } },
            { match: { userMessage: 'image-go' }, response: { content: 'saw it' } },
        ]
        calls.forEach(([name], i) =>
            fixtures.push({ match: { toolCallId: `call_h${i}` }, response: { content: `done ${name}` } }),
        )
        calls.forEach(([name, tool, args], i) =>
            fixtures.push({ match: { userMessage: `${name}-go` }, response: { toolCalls: [{ name: tool, arguments: args, id: `call_h${i}` }] } }),
        )
        const fxDir = join(root, 'fx')
        mkdirSync(fxDir)
        writeFileSync(join(fxDir, 'f.json'), JSON.stringify({ fixtures }))

        mock = await startMockLlm(fxDir, ['--latency', '40'])
        rec = startRequestRecorder(mock.url)
        // Asked before the config and data folders below are named, so this run makes none of them and
        // the server starts with neither there.
        await opencodeMajor(whichBinary('opencode')!)
        const env: Record<string, string> = {
            ...backendMockEnv('opencode', rec.url),
            BISMUTH_HOME: join(root, 'bhome'),
        }
        for (const x of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'])
            env[x] = tempDir(`bismuth-opencode-${x.toLowerCase()}-`)
        mkdirSync(env.BISMUTH_HOME)
        for (const [k, v] of Object.entries(env)) {
            saved[k] = process.env[k]
            process.env[k] = v
        }

        const B = CHAT_BACKENDS.opencode
        const chatId = `opencode-hidden-${Date.now()}`
        chats.push(chatId)
        const sessionFrames: ChatFrame[] = []
        const turn = async (text: string, images?: { media_type: string; data: string }[]) => {
            const c = makeChatFrameCollector(90_000)
            const sink = (f: ChatFrame) => {
                c.sink(f)
                if (f.type === 'session') sessionFrames.push(f)
                if (f.type === 'permission') B.respondPermission?.(chatId, (f as { id: string }).id, 'allow', false)
            }
            const before = rec!.requests.length
            B.sendMessage({ chatId, cwd: vault, sink, text, images: images as never })
            await c.waitFor(f => f.type === 'done')
            return { frames: c.frames, sent: JSON.stringify(rec!.requests.slice(before)) }
        }

        const open = makeChatFrameCollector(60_000)
        B.openSession({ chatId, cwd: vault, sink: open.sink })
        await open.waitFor(f => f.type === 'models')
        await B.setModel?.(chatId, 'mock/mock')
        await turn('hello')
        B.setPermissionMode?.(chatId, 'bypassPermissions')

        // A restricted vault runs a confined `serve`, not the per-turn run mode.
        const confined = serveChildren()
        expect(confined.length).toBe(1)
        const firstSession = (open.frames.find(f => f.type === 'session') as { sessionId: string }).sessionId

        // Images ride server mode in a restricted vault, as in an open one.
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAH+rM9QAAAABJRU5ErkJggg==', 'base64').toString('base64')
        const img = await turn('image-go', [{ media_type: 'image/png', data: png }])
        expect(JSON.stringify(img.frames)).not.toContain('Image attachments need')

        const results: Record<string, { frames: string; sent: string }> = {}
        for (const [name] of calls.slice(0, 6)) {
            const r = await turn(`${name}-go`)
            results[name] = { frames: JSON.stringify(r.frames), sent: r.sent }
        }
        const all = JSON.stringify(rec.requests)
        const allFrames = Object.values(results).map(r => r.frames).join('')
        expect(all).not.toContain(HIDDEN)
        expect(allFrames).not.toContain(HIDDEN)
        // The rename moved nothing and the file is intact.
        expect(existsSync(join(vault, 'moved.md'))).toBe(false)
        expect(readFileSync(secret, 'utf8')).toContain(HIDDEN)
        // Control: the visible file's text does arrive, by the read tool and by a shell cat.
        expect(results['read-visible'].sent + results['read-visible'].frames).toContain(VISIBLE)
        expect(results['cat-visible'].sent + results['cat-visible'].frames).toContain(VISIBLE)
        expect(serveChildren()).toEqual(confined)

        // Hide a second, never-read file: the next turn runs on a server for the new set, in the
        // same opencode session, and cannot read it by the read tool or a shell cat.
        writeFileSync(second, note('hidden', SECOND))
        const sentBefore = rec.requests.length
        const afterRead = await turn('read-second-go')
        const afterCat = await turn('cat-second-go')
        expect(JSON.stringify(rec.requests.slice(sentBefore))).not.toContain(SECOND)
        expect(afterRead.frames.length + afterCat.frames.length).toBeGreaterThan(0)
        expect(JSON.stringify([afterRead.frames, afterCat.frames])).not.toContain(SECOND)
        const now = serveChildren()
        expect(now.length).toBe(2)
        expect(now).toEqual(expect.arrayContaining(confined))
        expect(sessionFrames.map(f => (f as { sessionId: string }).sessionId).filter(id => id !== firstSession)).toEqual([])
        const history = JSON.stringify(await sessionHistoryFrames(firstSession, vault))
        expect(history).toContain('Hello!')
        expect(history).toContain('done cat-second')
    }, 240_000)
})
