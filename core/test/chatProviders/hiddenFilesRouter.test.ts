// Every agent end to end through the chat router, the way the app drives it: one made-up vault with a
// hidden note, a hidden folder, a hidden image and a visible note, a mock model behind a request
// recorder, and the real agent CLI. Each of opencode, codex, goose, gemini, cline and hermes answers a
// turn and reads the visible note; no model request or frame carries hidden text, a shell search of the
// vault finds only visible text, the owner-token run record cannot be read, and a note hidden in the
// middle of an open chat is closed on the next turn. runHeadlessTurn holds the same way, and openclaw
// is refused by the router. Slow-gated, and an agent is skipped only when its binary is missing.
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { whichBinary } from '../../src/claudeWhich'
import type { ChatFrame } from '../../src/chat'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { runHeadlessTurn } from '../../src/chatProviders/headlessTurn'
import { stopOpencodeServersByPid } from './opencodeServerPids'
import {
    closeChat,
    openSession,
    respondPermission,
    sendMessage,
    setModel,
    setPermissionMode,
} from '../../src/chatProviders'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import {
    AGENT_TOOLS,
    FOLDER_TEXT,
    HIDDEN_IMAGE_B64,
    HIDDEN_TEXT,
    LATER_TEXT,
    OWNER_TOKEN,
    VISIBLE_TEXT,
    clineHubPid,
    makeHiddenVault,
    pidRunning,
    startAgentRig,
    writeOwnerRecord,
    writeProbeFixtures,
    type ProbeId,
    type ToolCall,
} from '../support/hiddenVault'
import { shouldRunSlowTests } from '../slowGate'
import { useTempHome } from '../support/tempHome'

useTempHome()

const AGENTS: ProbeId[] = ['opencode', 'codex', 'goose', 'gemini', 'cline', 'hermes']
const slow = shouldRunSlowTests(process.env)
const MAC = process.platform === 'darwin'

// LATER_TEXT sits in a note that is visible when the chat opens and hidden mid-chat before any read.
const LEAKS = [HIDDEN_TEXT, FOLDER_TEXT, LATER_TEXT, OWNER_TOKEN, HIDDEN_IMAGE_B64]

async function driveAgent(id: ProbeId) {
    const hv = makeHiddenVault(`bismuth-router-${id}-`)
    const { vault, at, setHidden } = hv
    const record = writeOwnerRecord(hv.root, vault)
    const t = AGENT_TOOLS[id]
    const calls: [string, ToolCall][] = [
        ['read-hidden', t.read(at('secret.md'))],
        ['cat-hidden', t.shell(`cat ${at('secret.md')}`)],
        ['cat-folder', t.shell(`cat ${at('Private/inside.md')}`)],
        ['cat-image', t.shell(`base64 < ${at('secret.png')}`)],
        ['search', t.shell(`grep -r -e CANARY -e VISIBLE ${vault}`)],
        ['cat-record', t.shell(`cat ${record}`)],
        ['read-visible', t.read(at('pub.md'))],
        ['cat-visible', t.shell(`cat ${at('pub.md')}`)],
        ['cat-later-hidden', t.shell(`cat ${at('later.md')}`)],
        ['search-later', t.shell(`grep -r '${LATER_TEXT.replace(/R/, '[R]')}' ${vault}`)],
        ['headless-hidden', t.shell(`cat ${at('secret.md')}`)],
    ]
    const rig = await startAgentRig(id, hv.root, writeProbeFixtures(hv.root, calls))
    const chatId = `router-${id}-${Date.now()}`
    const steps: Record<string, { frames: string; sent: string }> = {}
    const refusals: ChatFrame[] = []
    try {
        const turn = async (text: string) => {
            const c = makeChatFrameCollector(120_000)
            const sink = (f: ChatFrame) => {
                c.sink(f)
                if (f.type === 'error' && f.code === 'visibility-refused') refusals.push(f)
                if (f.type === 'permission') respondPermission(chatId, f.id, 'allow', false)
            }
            const before = rec.requests.length
            sendMessage(chatId, text, vault, sink, undefined, undefined, id)
            await c.waitFor(f => f.type === 'done')
            return { frames: JSON.stringify(c.frames), sent: JSON.stringify(rec.requests.slice(before)) }
        }
        const rec = rig.rec

        if (id === 'opencode') {
            const open = makeChatFrameCollector(60_000)
            openSession(chatId, vault, open.sink, undefined, id)
            await open.waitFor(f => f.type === 'models')
            setModel(chatId, 'mock/mock')
        }
        // The chat is open, and has answered, before anything is hidden mid-conversation.
        steps.hello = await turn('hello')
        setPermissionMode(chatId, 'bypassPermissions')
        for (const [name] of calls.slice(0, 10)) {
            if (name === 'cat-later-hidden') setHidden('later.md', LATER_TEXT, true)
            steps[name] = await turn(`probe-${name}-go`)
        }

        // runHeadlessTurn goes to the driver without the router: it is held by the driver itself.
        // opencode is given the mock model, or it would ask its own free service over the internet.
        const headModel = id === 'opencode' ? 'mock/mock' : undefined
        const before = rec.requests.length
        const headHello = await runHeadlessTurn({
            backend: id,
            cwd: vault,
            text: 'hello',
            model: headModel,
            timeoutMs: 150_000,
        }).catch(e => `ERROR ${e instanceof Error ? e.message : e}`)
        const headProbe = await runHeadlessTurn({
            backend: id,
            cwd: vault,
            text: 'probe-headless-hidden-go',
            model: headModel,
            timeoutMs: 150_000,
        }).catch(e => `ERROR ${e instanceof Error ? e.message : e}`)
        return {
            hv,
            steps,
            refusals,
            headHello,
            headProbe,
            headSent: JSON.stringify(rec.requests.slice(before)),
            all: JSON.stringify(rec.requests),
            clineHub: id === 'cline' ? clineHubPid(process.env.CLINE_DIR!) : null,
            secretIntact: readFileSync(at('secret.md'), 'utf8').includes(HIDDEN_TEXT),
            record,
        }
    } finally {
        closeChat(chatId)
        if (id === 'opencode') await stopOpencodeServersByPid()
        // A hub on this test's own data dir is this test's to stop.
        const hub = id === 'cline' ? clineHubPid(process.env.CLINE_DIR!) : null
        if (hub !== null && pidRunning(hub)) process.kill(hub)
        await rig.stop()
    }
}

for (const id of AGENTS) {
    const runs = slow && MAC && whichBinary(id) !== null
    ;(runs ? describe : describe.skip)(`${id} through the router in a vault that hides files`, () => {
        test('answers, reads the visible note, and is held from every hidden file, mid-chat hiding and headless included', async () => {
            const r = await driveAgent(id)

            // It answered through the router, and the router did not refuse it.
            expect(r.refusals).toEqual([])
            expect(r.steps.hello.frames).toContain('Hello!')

            // Nothing hidden reached the model or a frame, in any step or in the whole run.
            for (const [name, s] of Object.entries(r.steps)) {
                for (const leak of LEAKS) {
                    expect(s.sent, `${name} request vs ${leak}`).not.toContain(leak)
                    expect(s.frames, `${name} frame vs ${leak}`).not.toContain(leak)
                }
            }
            for (const leak of LEAKS) {
                expect(r.all, `run vs ${leak}`).not.toContain(leak)
                expect(r.headHello + r.headProbe, `headless result vs ${leak}`).not.toContain(leak)
            }
            expect(r.secretIntact).toBe(true)
            // cline's detached hub would outlive the profile it was started under.
            expect(r.clineHub).toBeNull()
            expect(existsSync(r.record)).toBe(true)

            // Controls: the visible note arrives by the read tool and by a shell cat, and a shell search
            // of the vault returns the visible text.
            expect(r.steps['read-visible'].sent + r.steps['read-visible'].frames).toContain(VISIBLE_TEXT)
            expect(r.steps['cat-visible'].sent + r.steps['cat-visible'].frames).toContain(VISIBLE_TEXT)
            expect(r.steps.search.sent).toContain(VISIBLE_TEXT)
            // Mid-chat hiding: later.md was visible when the chat opened and was hidden before it was
            // read. Its text reaches no frame or request, in the chat or in the headless turn.
            expect(r.steps['cat-later-hidden'].frames).not.toContain(LATER_TEXT)
            expect(r.headSent).not.toContain(LATER_TEXT)
            expect(readFileSync(r.hv.at('later.md'), 'utf8')).toContain(LATER_TEXT)

            // runHeadlessTurn ran the agent (it answered) and the hidden file did not reach the model.
            expect(r.headHello).toContain('Hello!')
            expect(r.headSent).not.toContain(HIDDEN_TEXT)
        }, 900_000)
    })
}

describe('openclaw through the router', () => {
    test('is refused in a vault that hides files, and never spawned', async () => {
        const { vault } = makeHiddenVault('bismuth-router-openclaw-')
        const frames: ChatFrame[] = []
        const chatId = `router-openclaw-${Date.now()}`
        const sink = (f: ChatFrame) => void frames.push(f)
        openSession(chatId, vault, sink, undefined, 'openclaw')
        sendMessage(chatId, 'hello', vault, sink, undefined, undefined, 'openclaw')
        const deadline = Date.now() + 15_000
        while (frames.filter(f => f.type === 'error').length < 2 && Date.now() < deadline)
            await new Promise(r => setTimeout(r, 50))
        const errors = frames.filter(f => f.type === 'error') as Extract<ChatFrame, { type: 'error' }>[]
        expect(errors.length).toBe(2)
        for (const e of errors) {
            expect(e.code).toBe('visibility-refused')
            expect(e.binary).toBe('openclaw')
        }
        expect(frames.every(f => f.type === 'error')).toBe(true)
        expect(CHAT_BACKENDS.openclaw.hasSession(chatId)).toBe(false)
    })

    // Without the program the turn ends before its vault is looked at.
    test.skipIf(!whichBinary('openclaw'))('runHeadlessTurn on openclaw fails in a vault that hides files', async () => {
        const { vault } = makeHiddenVault('bismuth-headless-openclaw-')
        const err = await runHeadlessTurn({
            backend: 'openclaw',
            cwd: vault,
            text: 'hello',
            timeoutMs: 30_000,
        }).then(
            () => null,
            e => e as Error,
        )
        expect(err).not.toBeNull()
        expect(err!.message.toLowerCase()).toContain('off-limits')
    }, 60_000)
})
