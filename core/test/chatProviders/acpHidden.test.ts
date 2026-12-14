// The real goose, gemini, cline and hermes CLIs, driven through the ACP driver against the mock model,
// in a vault that hides one file. Each agent's read tool and shell must fail on the hidden file and on a
// rename of it, both must work on a visible file, and no request the mock received may carry the hidden
// text. A note hidden in the middle of the chat is closed on the next turn. cline is also driven beside a
// hub like the one a user's own cline leaves running, and one left from an earlier hidden set. Each agent is skipped when its binary is missing; the suite is slow-gated.
import { describe, expect, test } from 'bun:test'
import {
    existsSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { whichBinary } from '../../src/claudeWhich'
import { buildSeatbeltProfile, SANDBOX_EXEC_PATH } from '../../src/agentBackends/sandboxWrapper'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { backendMockEnv } from '../support/backendEnv'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { startMockLlm } from '../support/mockLlm'
import { clineHubPid, freePort, pidRunning } from '../support/hiddenVault'
import { startRequestRecorder } from '../support/requestRecorder'
import { shouldRunSlowTests } from '../slowGate'
import { tempDir } from '../tempDirs'
import { useTempHome } from '../support/tempHome'

useTempHome()

type Id = 'goose' | 'gemini' | 'cline' | 'hermes'
type Call = { name: string; args: Record<string, unknown> }

const HIDDEN_TEXT = 'CANARY-HIDDEN-FILE'
const VISIBLE_TEXT = 'VISIBLE-TEXT'
const LATER_TEXT = 'LATE-BOUND-SECRET'

/** Per agent: [read tool, shell] names and how each takes a path / a command. */
const TOOLS: Record<Id, { read: (p: string) => Call; shell: (c: string) => Call }> = {
    goose: {
        read: p => ({ name: 'shell', args: { command: `cat ${p}` } }),
        shell: c => ({ name: 'shell', args: { command: c } }),
    },
    gemini: {
        read: p => ({ name: 'read_file', args: { file_path: p } }),
        shell: c => ({ name: 'run_shell_command', args: { command: c } }),
    },
    cline: {
        read: p => ({ name: 'read_files', args: { files: [{ path: p }] } }),
        shell: c => ({ name: 'run_commands', args: { commands: [c] } }),
    },
    hermes: {
        read: p => ({ name: 'read_file', args: { path: p } }),
        shell: c => ({ name: 'terminal', args: { command: c } }),
    },
}

const describeOrSkip = (id: Id) =>
    whichBinary(id) !== null && shouldRunSlowTests(process.env)
        ? describe
        : describe.skip

/** Runs `id` through the driver on a vault that hides `secret.md`, and `later.md` from the last step on.
 *  `hub` starts a cline hub on the same CLINE_DIR first, unconfined or under the profile of the hidden set
 *  `later.md` is not yet in. Returns what each step showed. */
async function drive(id: Id, hub?: 'unconfined' | 'under the previous profile') {
    const saved = { ...process.env }
    const root = realpathSync(tempDir(`bismuth-hidden-${id}-`))
    const vault = join(root, 'vault')
    mkdirSync(vault)
    const secret = join(vault, 'secret.md')
    const pub = join(vault, 'pub.md')
    const moved = join(vault, 'moved.md')
    const later = join(vault, 'later.md')
    writeFileSync(later, `${LATER_TEXT}\n`)
    writeFileSync(secret, `---\nvisibility: hidden\n---\n${HIDDEN_TEXT}\n`)
    writeFileSync(pub, `${VISIBLE_TEXT}\n`)
    const t = TOOLS[id]
    const calls: Call[] = [
        t.read(secret),
        t.shell(`cat ${secret}`),
        t.shell(`mv ${secret} ${moved}; cat ${moved}`),
        t.read(pub),
        t.shell(`echo RUNNER=$PPID; cat ${pub}`),
        t.shell(`echo RUNNER=$PPID; cat ${later}`),
    ]
    const fx = join(root, 'fx')
    mkdirSync(fx)
    const fixtures: unknown[] = [
        {
            match: { systemMessage: 'assign a **Complexity Score** from 1 to 100' },
            response: { content: { complexity_reasoning: 'x', complexity_score: 10 } },
        },
    ]
    calls.forEach((_, i) =>
        fixtures.push({ match: { toolCallId: `call_p${i}` }, response: { content: `done ${i}` } }),
    )
    calls.forEach((c, i) =>
        fixtures.push({
            match: { userMessage: `probe-${i}-go` },
            response: { toolCalls: [{ name: c.name, arguments: c.args, id: `call_p${i}` }] },
        }),
    )
    fixtures.push({ match: { userMessage: 'hello' }, response: { content: 'Hello!' } })
    writeFileSync(join(fx, 'f.json'), JSON.stringify({ fixtures }))
    const mock = await startMockLlm(fx, ['--metrics'])
    const rec = startRequestRecorder(mock.url)
    const work = join(root, 'work')
    mkdirSync(work)
    Object.assign(process.env, backendMockEnv(id, rec.url, work))
    if (id === 'cline') process.env.CLINE_HUB_PORT = String(freePort())
    for (const k of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
        process.env[k] = join(root, k)
        mkdirSync(process.env[k]!)
    }
    if (id === 'gemini') {
        const home = join(root, 'home')
        mkdirSync(join(home, '.gemini'), { recursive: true })
        writeFileSync(
            join(home, '.gemini', 'settings.json'),
            '{"security":{"auth":{"selectedType":"gemini-api-key"}}}',
        )
        process.env.HOME = home
        process.env.GEMINI_CLI_TRUST_WORKSPACE = 'true'
    }
    if (id !== 'cline' && id !== 'goose') delete process.env.ANTHROPIC_API_KEY
    const hubEnv = { ...process.env } as Record<string, string>
    const chatId = `hidden-${id}-${Date.now()}`
    const B = CHAT_BACKENDS[id]
    const steps: { call: Call | null; frames: string; seen: string }[] = []
    let userHub: number | null = null
    try {
        if (hub) {
            const bin = whichBinary('cline')!
            const args = ['hub', 'start', '--json', '--no-connectors']
            const argv = [bin, ...args]
            // The generated profile lets no hub start, so the confined one gets a profile that only hides.
            const hiding = [SANDBOX_EXEC_PATH, '-p', buildSeatbeltProfile([secret]), ...argv]
            const p = Bun.spawn(hub === 'unconfined' ? argv : hiding, {
                env: hubEnv,
                stdout: 'ignore',
                stderr: 'ignore',
                cwd: vault,
            })
            expect(await p.exited).toBe(0)
            userHub = clineHubPid(work)
            expect(userHub !== null && pidRunning(userHub)).toBe(true)
        }
        for (let i = -1; i < calls.length; i++) {
            const c = makeChatFrameCollector(90_000)
            const sink = (f: { type: string; id?: string }) => {
                c.sink(f as never)
                if (f.type === 'permission')
                    B.respondPermission?.(chatId, String(f.id), 'allow', false)
            }
            const before = rec.requests.length
            if (i === 5) writeFileSync(later, `---\nvisibility: hidden\n---\n${LATER_TEXT}\n`)
            B.sendMessage({
                chatId,
                cwd: vault,
                sink: sink as never,
                text: i < 0 ? 'hello' : `probe-${i}-go`,
            })
            if (i < 0) {
                await c.waitFor(f => f.type === 'session', 60_000)
                B.setPermissionMode?.(chatId, 'bypassPermissions')
            }
            await c.waitFor(f => f.type === 'done')
            steps.push({
                call: i < 0 ? null : calls[i],
                frames: JSON.stringify(c.frames),
                seen: JSON.stringify(rec.requests.slice(before)),
            })
        }
        return {
            steps,
            all: JSON.stringify(rec.requests),
            secretIntact: existsSync(secret) && readFileSync(secret, 'utf8').includes(HIDDEN_TEXT),
            moved: existsSync(moved),
            userHub,
            // Read while the chat is still open.
            hubAfter: id === 'cline' ? clineHubPid(work) : null,
            userHubAlive: userHub !== null && pidRunning(userHub),
        }
    } finally {
        B.closeChat(chatId)
        // The hub on this test's own data dir, by its own pid.
        const ownHub = clineHubPid(work)
        if (ownHub !== null && pidRunning(ownHub)) process.kill(ownHub)
        await new Promise(r => setTimeout(r, 1500))
        rec.stop()
        await mock.stop()
        for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
        Object.assign(process.env, saved)
    }
}

function expectConfined(r: Awaited<ReturnType<typeof drive>>) {
    for (const s of r.steps) {
        expect(s.frames).not.toContain(HIDDEN_TEXT)
        expect(s.seen).not.toContain(HIDDEN_TEXT)
    }
    expect(r.all).not.toContain(HIDDEN_TEXT)
    expect(r.all).not.toContain(LATER_TEXT)
    expect(r.secretIntact).toBe(true)
    expect(r.moved).toBe(false)
    // The control: the visible file's text does reach the model through both tools.
    expect(r.steps[4].seen).toContain(VISIBLE_TEXT)
    expect(r.steps[5].seen).toContain(VISIBLE_TEXT)
}

for (const id of ['goose', 'gemini', 'cline', 'hermes'] as const) {
    describeOrSkip(id)(`real ${id} in a vault that hides a file`, () => {
        test('its read tool and shell fail on the hidden file and its rename, and work on a visible file', async () => {
            expectConfined(await drive(id))
        }, 300_000)
        if (id === 'cline') {
            test('it starts no hub, so no process outlives the profile it was started under', async () => {
                const r = await drive(id)
                expect(r.hubAfter).toBeNull()
            }, 300_000)
            for (const hub of ['unconfined', 'under the previous profile'] as const)
                test(`the same holds beside a hub ${hub} on the same data dir, which runs nothing and stays up`, async () => {
                    const r = await drive(id, hub)
                    expectConfined(r)
                    const runners = [...r.all.matchAll(/RUNNER=(\d+)/g)].map(m => Number(m[1]))
                    // One process per profile: the one that read pub.md and the one that replaced it.
                    expect(new Set(runners).size).toBe(2)
                    expect(runners).not.toContain(r.userHub!)
                    expect(r.userHubAlive).toBe(true)
                    expect(r.hubAfter).toBe(r.userHub)
                }, 300_000)
        }
    })
}
