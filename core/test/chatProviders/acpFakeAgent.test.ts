import { tempDir } from '../helpers'
// core/test/chatProviders/acpFakeAgent.test.ts
// Task 4 of the offline-integration-testing plan: drive core/src/chatProviders/acp/driver.ts against
// a FAKE ACP agent (core/test/support/fakeAcpAgent.ts) rather than a real CLI, specifically to cover
// the model-shape version-skew branch (./protocol.ts's detectModelShape) that NO single real ACP
// agent installed on any one machine can exercise both sides of: an agent's `session/new` response
// either reports the OLD `models.availableModels`/`currentModelId` shape (still-shipping
// 0.14.1-pinned adapters, and cline's own bundled dispatch) or the NEW `configOptions` shape (SDKs
// ~0.20+) — never both from the same binary. This test controls which shape comes back via the fake
// agent's FAKE_ACP_MODEL_SHAPE env var, proving the driver's branch logic against BOTH, in one file,
// with zero dependency on any ACP CLI being installed and zero network access at all (the fake agent
// never makes an HTTP call of any kind — there is no model API on the other end of it, mock or
// real).
//
// STUB-BINARY PATTERN: mirrors relay/test/wrap.test.ts exactly — write an executable stub file
// NAMED like a real ACP agent binary ("cline", chosen
// because agents.ts's cline entry has the simplest args list, `["--acp"]`, no fallbackArgs retry to
// account for) into a throwaway temp dir, PREPEND that dir onto PATH so core/src/claudeWhich.ts's
// whichBinary("cline") resolves the stub instead of any real `cline` this machine might have
// installed elsewhere on PATH, then drive the REAL, unmodified chatProviders/acp/driver.ts (via
// CHAT_BACKENDS.cline from ../../src/chatProviders/backends — the same registry chat.ts's WS layer
// dispatches through) exactly as production does. The stub's OWN body just execs
// fakeAcpAgent.ts — the JSON-RPC protocol logic lives there, not in this file.
//
// No production files were changed for this task.
//
// PID-VERIFIED TEARDOWN (task-F, test-isolation hardening): retrofitted onto the shared
// ../support/acpFakeAgentProcess.ts helper — the same module acpAbortFakeAgent.test.ts and
// acpQueueFakeAgent.test.ts already consume — rather than this file's own former inline
// mkdtempSync/writeFileSync/chmodSync stub-writer. `closeChat()` only SENDS a signal
// (SIGTERM, escalating to SIGKILL after driver.ts's own grace window); it never confirms the
// process actually exited. Without a pid-backed poll, a survivor goes unnoticed — the same class of
// bug fixed for openclaw (F1) and for the sibling ACP fake-agent files earlier — and this file's own
// per-test temp dirs (`bismuth-acp-fake-stub-*`/`bismuth-acp-fake-echo-*`) were found leaked in
// tmpdir() with no live process attached (F2). Teardown below now confirms every pid it captured is
// actually gone BEFORE removing directories, and removes directories regardless of whether that
// confirmation succeeds.
import {
    afterAll,
    afterEach,
    beforeEach,
    describe,
    expect,
    test,
} from 'bun:test'
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import {
    makeAcpFakeAgentStubDir,
    pidAlive,
    waitForPidFile,
    waitProcessesGone,
} from '../support/acpFakeAgentProcess'
import { useTempHome } from '../support/tempHome'
import { shouldRunSlowTests } from '../slowGate'
import { hasSandbox } from '../support/machine'

const FAKE_AGENT_SCRIPT = join(
    import.meta.dir,
    '..',
    'support',
    'fakeAcpAgent.ts',
)
const FAKE_TURN_TEXT = 'Hello from the fake ACP agent' // must match fakeAcpAgent.ts's own constant

/** One `{method, params}` line per inbound JSON-RPC request the fake agent received, in arrival
 *  order — see fakeAcpAgent.ts's `echo()`. Tolerant of the file not existing yet (an empty array,
 *  not a throw) since a test may poll this before the fake agent has written its first line, AND
 *  of a torn read (this is polled from inside waitForCondition's `check()` while the fake agent may
 *  be mid-`appendFileSync` on the last line) — a line that doesn't parse yet is dropped rather than
 *  thrown, so a read racing a write fails the CURRENT poll (retried 50ms later, once the write has
 *  landed) instead of failing the whole test on a spurious JSON.parse error. */
function readEchoLines(path: string): { method: string; params: unknown }[] {
    let text: string
    try {
        text = readFileSync(path, 'utf8')
    } catch {
        return []
    }
    const out: { method: string; params: unknown }[] = []
    for (const l of text
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean)) {
        try {
            out.push(JSON.parse(l) as { method: string; params: unknown })
        } catch {
            /* a torn/partially-written line — see this function's doc comment */
        }
    }
    return out
}

async function waitForCondition(
    check: () => boolean,
    timeoutMs: number,
    description: string,
): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        if (check()) return
        await new Promise(r => setTimeout(r, 50))
    }
    throw new Error(`timeout waiting for: ${description}`)
}

// Spawns real processes/sockets, so it is gated as a SLOW suite (see slowGate.ts): the
// pre-commit gate skips it for latency; pre-push and CI still run it in full.
const describeOrSkipSlow = shouldRunSlowTests(process.env)
    ? describe
    : describe.skip

describeOrSkipSlow(
    'the ACP driver against a fake agent (zero network access, zero CLI dependency)',
    () => {
        let stubDir: string | undefined
        let pidDir: string | undefined
        // `| undefined`, reset at the top of every beforeEach (review finding, Minor 1): without this, a
        // beforeEach that throws AFTER a previous test's own pidFile was assigned (e.g. mkdtempSync for
        // pidDir failing on a LATER test) would leave pidFile pointing at the PREVIOUS test's already-
        // removed path — stale state surviving a throw, the same class of bug stubDir/pidDir already
        // guard against.
        let pidFile: string | undefined
        let savedPath: string | undefined
        let savedClineDir: string | undefined
        let savedShape: string | undefined
        let savedEchoFile: string | undefined
        // Set only by the setModel test (below), which is the one test that needs an echo file — cleaned
        // up here unconditionally (a code-review finding: it was previously created with mkdtempSync and
        // never removed, leaving a `bismuth-acp-fake-echo-*` dir in $TMPDIR after every run).
        let echoDir: string | undefined
        // An empty vault: a bare /tmp is too big for the hidden-file walk, and a chat there is refused.
        let vaultDir = ''
        const chatIds: string[] = []
        // Pids this test itself caused to exist (via waitForPidFile, called once each test's own process is
        // confirmed up), verified gone in afterEach — mirrors acpAbortFakeAgent.test.ts's/
        // acpQueueFakeAgent.test.ts's identical shape.
        const spawnedPids: number[] = []

        beforeEach(() => {
            // Snapshot env BEFORE anything that can throw (makeAcpFakeAgentStubDir: mkdtempSync/
            // writeFileSync/chmodSync) — a final-review finding, the same env-save-ordering class of bug
            // fixed elsewhere on this branch: on a first-beforeEach throw here, `savedPath` would stay
            // `undefined`, and afterEach's restore (`if (savedPath === undefined) delete process.env.PATH`)
            // would then strip PATH from the shared `bun test` process for every LATER test that spawns a
            // subprocess.
            vaultDir = tempDir('bismuth-acp-fake-vault-')
            savedPath = process.env.PATH
            savedClineDir = process.env.CLINE_DIR
            savedShape = process.env.FAKE_ACP_MODEL_SHAPE
            savedEchoFile = process.env.FAKE_ACP_ECHO_FILE
            echoDir = undefined
            stubDir = undefined
            pidDir = undefined
            pidFile = undefined
            pidDir = tempDir('bismuth-acp-fake-pid-')
            pidFile = join(pidDir, 'agent.pid')
            stubDir = makeAcpFakeAgentStubDir(
                'bismuth-acp-fake-stub-',
                'cline',
                FAKE_AGENT_SCRIPT,
                pidFile,
            )
            // Prepended, not appended: must win over any real `cline` this machine happens to have
            // installed elsewhere on PATH.
            process.env.PATH = `${stubDir}:${savedPath ?? ''}`
            // A cline spawn writes its Bismuth tool under CLINE_DIR: keep it inside the stub dir so no
            // test touches the real ~/.cline.
            process.env.CLINE_DIR = join(stubDir, 'cline-home')
        })

        afterEach(async () => {
            for (const id of chatIds.splice(0))
                CHAT_BACKENDS.cline.closeChat(id)
            if (savedClineDir === undefined) delete process.env.CLINE_DIR
            else process.env.CLINE_DIR = savedClineDir
            if (savedPath === undefined) delete process.env.PATH
            else process.env.PATH = savedPath
            if (savedShape === undefined)
                delete process.env.FAKE_ACP_MODEL_SHAPE
            else process.env.FAKE_ACP_MODEL_SHAPE = savedShape
            if (savedEchoFile === undefined)
                delete process.env.FAKE_ACP_ECHO_FILE
            else process.env.FAKE_ACP_ECHO_FILE = savedEchoFile

            // closeChat() only SENDS a signal (SIGTERM, escalating to SIGKILL after driver.ts's own grace
            // window) — it does not wait for the process to exit. Poll by OWNED pid (never a `pgrep -f`
            // pattern match) via the shared helper; do the temp-dir cleanup regardless of the outcome, THEN
            // throw if anything survived — see acpFakeAgentProcess.ts's own header for why cleanup must not
            // be skippable by this check's own failure.
            const stillAlive = await waitProcessesGone(spawnedPids.splice(0))

            if (stubDir) rmSync(stubDir, { recursive: true, force: true })
            if (echoDir) rmSync(echoDir, { recursive: true, force: true })
            if (pidDir) rmSync(pidDir, { recursive: true, force: true })

            if (stillAlive.length > 0) {
                throw new Error(
                    `acpFakeAgent.test: fake-agent pid(s) ${stillAlive.join(', ')} still alive after closeChat — a real leak.`,
                )
            }
        }, 30_000)

        afterAll(() => {
            // Belt-and-suspenders: afterEach already restores these, but a thrown assertion mid-test must
            // never leave a later, unrelated test file in this same process pointed at a stub PATH.
            if (savedPath !== undefined) process.env.PATH = savedPath
            if (savedShape !== undefined)
                process.env.FAKE_ACP_MODEL_SHAPE = savedShape
            if (savedEchoFile !== undefined)
                process.env.FAKE_ACP_ECHO_FILE = savedEchoFile
        })

        test('OLD model shape (models.availableModels/currentModelId): driver reports it faithfully and a turn completes', async () => {
            process.env.FAKE_ACP_MODEL_SHAPE = 'old'
            const chatId = 'acp-fake-old-' + Date.now()
            chatIds.push(chatId)
            // Below the test's own 30_000ms Bun timeout (below, third arg to `test(...)`) — a code-review
            // finding: these matched exactly, so on a hang the collector's own diagnostic rejection
            // ("timeout waiting for frame; saw: [...]") could never fire before Bun's generic timeout cut
            // it off first, losing the frame-type trace that's the whole point of that message.
            const { sink, frames, waitFor } = makeChatFrameCollector(24_000)

            CHAT_BACKENDS.cline.sendMessage({
                chatId,
                cwd: vaultDir,
                sink,
                text: 'hello',
            })

            // Captured as early as possible (review Minor 2: a pid captured only after later frame waits
            // leaves the leak check vacuous for this test if it fails BEFORE reaching that point, even
            // though the process was already spawned) — the stub writes its own pid before exec'ing into
            // the fake agent, independent of ACP protocol progress, so this never races the frames below.
            const pid = await waitForPidFile(pidFile!)
            spawnedPids.push(pid)
            expect(pidAlive(pid)).toBe(true) // sanity: alive now, so "not alive after teardown" means something

            const modelsFrame = await waitFor(f => f.type === 'models')
            expect(modelsFrame.type).toBe('models')
            if (modelsFrame.type === 'models') {
                expect(modelsFrame.models.map(m => m.value).sort()).toEqual([
                    'fake-model-a',
                    'fake-model-b',
                ])
                // Old-shape signature per protocol.ts's detectModelShape: description comes from the
                // availableModels entry's own `description` field, and effortLevels is ALWAYS [] (the old
                // shape carries no thought_level-equivalent sibling at all).
                const a = modelsFrame.models.find(
                    m => m.value === 'fake-model-a',
                )!
                expect(a.description).toBe('old-shape model a')
                expect(a.effortLevels).toEqual([])
            }

            const sessionFrame = await waitFor(f => f.type === 'session')
            expect(sessionFrame.type).toBe('session')
            if (sessionFrame.type === 'session')
                expect(sessionFrame.sessionId).toStartWith('fake-session-old-')

            const assistantText = await waitFor(
                f => f.type === 'assistant-text',
            )
            if (assistantText.type === 'assistant-text')
                expect(assistantText.text).toBe(FAKE_TURN_TEXT)

            const done = await waitFor(f => f.type === 'done')
            expect(done.type).toBe('done')
            const resultIdx = frames.findIndex(f => f.type === 'result')
            const doneIdx = frames.findIndex(f => f.type === 'done')
            expect(resultIdx).toBeGreaterThanOrEqual(0)
            expect(doneIdx).toBeGreaterThan(resultIdx)
            if (frames[resultIdx].type === 'result')
                expect(frames[resultIdx].isError).toBe(false)
        }, 30_000)

        test('NEW model shape (configOptions, category "model" + sibling "thought_level"): driver reports it faithfully, effortLevels populated, and a turn completes', async () => {
            process.env.FAKE_ACP_MODEL_SHAPE = 'new'
            const chatId = 'acp-fake-new-' + Date.now()
            chatIds.push(chatId)
            const { sink, waitFor } = makeChatFrameCollector(24_000) // below the 30_000ms Bun timeout below — see the OLD-shape test's identical comment

            CHAT_BACKENDS.cline.sendMessage({
                chatId,
                cwd: vaultDir,
                sink,
                text: 'hello',
            })

            // Captured as early as possible — see the OLD-shape test's identical comment (review Minor 2).
            const pid = await waitForPidFile(pidFile!)
            spawnedPids.push(pid)
            expect(pidAlive(pid)).toBe(true) // sanity: alive now, so "not alive after teardown" means something

            const modelsFrame = await waitFor(f => f.type === 'models')
            expect(modelsFrame.type).toBe('models')
            if (modelsFrame.type === 'models') {
                expect(modelsFrame.models.map(m => m.value).sort()).toEqual([
                    'fake-model-x',
                    'fake-model-y',
                ])
                // New-shape signature: description is always "" (protocol.ts never populates it from
                // configOptions — there is no per-model description field in that shape), and effortLevels
                // rides the SIBLING "thought_level" configOptions entry's own option names, applied to
                // EVERY model entry alike (ACP has no per-model effort granularity — see protocol.ts's
                // detectModelShape doc comment).
                const x = modelsFrame.models.find(
                    m => m.value === 'fake-model-x',
                )!
                expect(x.description).toBe('')
                expect(x.effortLevels).toEqual(['Low', 'High'])
                const y = modelsFrame.models.find(
                    m => m.value === 'fake-model-y',
                )!
                expect(y.effortLevels).toEqual(['Low', 'High'])
            }

            const sessionFrame = await waitFor(f => f.type === 'session')
            if (sessionFrame.type === 'session')
                expect(sessionFrame.sessionId).toStartWith('fake-session-new-')

            const assistantText = await waitFor(
                f => f.type === 'assistant-text',
            )
            if (assistantText.type === 'assistant-text')
                expect(assistantText.text).toBe(FAKE_TURN_TEXT)

            await waitFor(f => f.type === 'done')
        }, 30_000)

        test("setModel dispatches the NEW shape's session/set_config_option with the new value on the wire, and a turn started right after still completes", async () => {
            // Code-review finding on this task's first pass: the old version of this test never observed
            // WHICH wire method setModel actually sent (driver.ts's setModel is fire-and-forget with a
            // swallowed `.catch()`, so `expect(...).not.toThrow()` could not fail for any input, including
            // a typo'd chatId), and it called setModel LAST, so its title's "a turn started right after
            // still completes" claim was untested. Fixed: FAKE_ACP_ECHO_FILE makes the fake agent record
            // every inbound {method, params} to a file this test reads directly (see fakeAcpAgent.ts's
            // `echo()`), and a SECOND real turn is sent and awaited after setModel.
            process.env.FAKE_ACP_MODEL_SHAPE = 'new'
            echoDir = tempDir('bismuth-acp-fake-echo-')
            const echoFile = join(echoDir, 'echo.jsonl')
            process.env.FAKE_ACP_ECHO_FILE = echoFile

            const chatId = 'acp-fake-setmodel-' + Date.now()
            chatIds.push(chatId)
            const { sink, frames, waitFor } = makeChatFrameCollector(30_000)

            CHAT_BACKENDS.cline.sendMessage({
                chatId,
                cwd: vaultDir,
                sink,
                text: 'hello',
            })

            // Captured as early as possible — see the OLD-shape test's identical comment (review Minor 2).
            const pid = await waitForPidFile(pidFile!)
            spawnedPids.push(pid)
            expect(pidAlive(pid)).toBe(true) // sanity: alive now, so "not alive after teardown" means something

            await waitFor(f => f.type === 'models')
            await waitFor(f => f.type === 'done') // first turn settled

            const doneCountBeforeSecondTurn = frames.filter(
                f => f.type === 'done',
            ).length

            CHAT_BACKENDS.cline.setModel(chatId, 'fake-model-y')

            // The actual dispatch assertion: wait for the fake agent to have logged a
            // session/set_config_option call carrying the new value — not just "setModel didn't throw"
            // (which proves nothing; see the finding above), but that the RIGHT wire method fired with
            // the RIGHT payload.
            await waitForCondition(
                () =>
                    readEchoLines(echoFile).some(
                        l =>
                            l.method === 'session/set_config_option' &&
                            (l.params as { value?: string })?.value ===
                                'fake-model-y',
                    ),
                5_000,
                'a session/set_config_option echo line with value:"fake-model-y"',
            )
            const setModelCalls = readEchoLines(echoFile).filter(
                l => l.method === 'session/set_config_option',
            )
            expect(setModelCalls.length).toBeGreaterThanOrEqual(1)
            expect(
                (setModelCalls[0].params as { configId?: string }).configId,
            ).toBe('model-config')
            // And NOT the old shape's method — proves the driver's shape-branch actually picked the NEW
            // dispatch target for a NEW-shape session, not just "some" method.
            expect(
                readEchoLines(echoFile).some(
                    l => l.method === 'session/set_model',
                ),
            ).toBe(false)

            // The second clause of this test's title: a turn started right after setModel must still
            // complete. Waiting for a NEW "done" (by count, not by predicate-match) — makeChatFrameCollector's
            // waitFor would otherwise resolve immediately off the FIRST turn's already-collected "done"
            // frame, proving nothing about this second turn.
            CHAT_BACKENDS.cline.sendMessage({
                chatId,
                cwd: vaultDir,
                sink,
                text: 'hello again',
            })
            await waitForCondition(
                () =>
                    frames.filter(f => f.type === 'done').length >
                    doneCountBeforeSecondTurn,
                10_000,
                'a second "done" frame after setModel',
            )
        }, 40_000)

        test("sendMessage()'s reopen branch (reattachSessionSink) flushes a buffered turn to the NEW sink without an extra synthetic done", async () => {
            // Regression coverage for core/src/chatProviders/acp/driver.ts's sendMessage() "existing
            // session" branch, which must call sessionSink.ts's reattachSessionSink (flush, no synthetic
            // `done`) rather than rebindSessionSink (flush, THEN push a synthetic `done` whenever no turn
            // is active — which it always is right here, since turn 1 finishes before turn 2 is sent).
            // Swapping the two is a one-word change no prior test in this file catches — and this is the
            // ONE driver of the four whose coverage needs no real CLI binary at all (the fake agent),
            // guaranteed to run on every machine regardless of what's installed.
            process.env.FAKE_ACP_MODEL_SHAPE = 'old'
            const chatId = 'acp-fake-reopen-' + Date.now()
            chatIds.push(chatId)
            const {
                sink: sink1,
                frames: frames1,
                waitFor: waitFor1,
            } = makeChatFrameCollector(24_000)

            // Pre-create the session and wait for the handshake to finish (openSession/sendMessage both
            // spawn+register the session ASYNCHRONOUSLY — detaching before the "session" frame arrives
            // would find no session yet and silently no-op).
            CHAT_BACKENDS.cline.openSession({
                chatId,
                cwd: vaultDir,
                sink: sink1,
            })

            // Captured as early as possible, before even the "session" frame wait below (review Minor 2:
            // a pid captured only after a later frame arrives leaves the leak check vacuous for a test
            // that fails before reaching that point, even though the process was already spawned by
            // openSession() above) — the stub writes its own pid before exec'ing, independent of protocol
            // progress.
            const pid = await waitForPidFile(pidFile!)
            spawnedPids.push(pid)
            expect(pidAlive(pid)).toBe(true) // sanity: alive now, so "not alive after teardown" means something

            await waitFor1(f => f.type === 'session')

            // Queue turn 1 (kicks off session/prompt), then detach IMMEDIATELY (synchronously, same tick)
            // — runOrQueue's own turn work is asynchronous past its first await, so this reliably wins the
            // race: nothing from THIS turn's prompt response has been emitted to sink1 yet.
            CHAT_BACKENDS.cline.sendMessage({
                chatId,
                cwd: vaultDir,
                sink: sink1,
                text: 'hello',
            })
            // Assert the return value itself, not just its side effect: nothing else in this suite pins
            // that a driver's detachSink actually reports success/rejection (all four call sites were bare
            // expression statements) — a driver rewritten to `detachSessionSink(s, sink); return true;`
            // would re-arm the identity-guard bug for that backend with the whole suite green. This is the
            // one CLI-free file among the four, so it's the one guaranteed to run and catch it everywhere.
            expect(CHAT_BACKENDS.cline.detachSink(chatId, sink1)).toBe(true)
            // The guard's negative case, exercised live (not just at the sessionSink.ts unit level): a
            // mismatched sink must be rejected — false, no state change — even against a real session.
            expect(CHAT_BACKENDS.cline.detachSink(chatId, () => {})).toBe(false)

            // Give the whole first turn (assistant-text, result, done) time to complete while detached.
            await new Promise(r => setTimeout(r, 2000))
            expect(frames1.some(f => f.type === 'assistant-text')).toBe(false)
            expect(frames1.some(f => f.type === 'done')).toBe(false)

            // Reopen with a FRESH sink — the driver's sendMessage() "existing session" branch.
            const {
                sink: sink2,
                frames: frames2,
                waitFor: waitFor2,
            } = makeChatFrameCollector(24_000)
            CHAT_BACKENDS.cline.sendMessage({
                chatId,
                cwd: vaultDir,
                sink: sink2,
                text: 'hello',
            })

            // Wait for the FULL picture to settle — 2 done frames total (turn 1's buffered done, then
            // turn 2's own done) — BEFORE checking anything about order. Checking order right after the
            // first assistant-text (before turn 1's own result/done have necessarily landed yet) is a race;
            // waiting for both dones first makes every ordering check below run against a stable array.
            await waitFor2(
                _f => frames2.filter(x => x.type === 'done').length >= 2,
                12_000,
            )

            // Turn 1's buffered tail must have arrived on sink2 (the flush) — assistant-text then done, in
            // order — as the FIRST content, ahead of turn 2's own.
            const firstAssistantIdx = frames2.findIndex(
                f => f.type === 'assistant-text',
            )
            expect(firstAssistantIdx).toBeGreaterThanOrEqual(0)
            const firstAssistant = frames2[firstAssistantIdx]
            if (firstAssistant.type === 'assistant-text')
                expect(firstAssistant.text).toBe(FAKE_TURN_TEXT)
            const firstDoneIdx = frames2.findIndex(f => f.type === 'done')
            expect(firstDoneIdx).toBeGreaterThan(firstAssistantIdx)

            // THE discriminating assertion. Under the reattach→rebind sabotage, rebindSessionSink's
            // synthetic `done` fires SYNCHRONOUSLY inside sendMessage's "existing session" branch
            // whenever turnActive is false at that moment — true both for the FIRST sendMessage call
            // above (the session already exists via openSession, caught by the earlier
            // frames1.some(done) assertion) and for THIS reopen call (turn 1 already finished), so
            // frames2 already holds 2 done frames before turn 2's OWN text has even been requested —
            // done.length === 2 PASSES even under the sabotage, since the wait above resolves off that
            // already-collected count without ever waiting for turn 2 to run. It's assistant-text.length
            // that actually catches it here.
            expect(frames2.filter(f => f.type === 'done').length).toBe(2)
            expect(
                frames2.filter(f => f.type === 'assistant-text').length,
            ).toBe(2)
        }, 40_000)
    },
)

// The hidden-file confinement around the driver: both spawn sites run under it, each turn re-resolves it,
// and a changed hidden set replaces the process with a confined one that loads the same session.
// A confined agent writes only in its vault and its own state, so the stand-in records there: its pid file,
// `modes`, echo and read log all sit at the root of the test's vault.
describeOrSkipSlow('the ACP driver keeps its agent confined to the hidden files', () => {
    // Where nothing can hold an agent, a vault that hides files refuses it before it starts.
    const onHeld = test.skipIf(!hasSandbox)
    useTempHome()
    const HIDDEN = '---\nvisibility: hidden\n---\nSECRET-BODY\n'
    let savedPath: string | undefined
    let savedClineDir: string | undefined
    let savedEnv: Record<string, string | undefined> = {}
    let dirs: string[] = []
    /** The vault of the running test, where its stand-in writes. */
    let records = ''
    let pidFile = ''
    const chatIds: [keyof typeof CHAT_BACKENDS, string][] = []
    const spawned: number[] = []
    const FAKE_ENV = [
        'FAKE_ACP_MODEL_SHAPE',
        'FAKE_ACP_ECHO_FILE',
        'FAKE_ACP_REPLAY_ON_LOAD',
        'FAKE_ACP_REJECT_SESSION_LOAD',
        'FAKE_ACP_REJECT_SESSION_LOAD_CODE',
        'FAKE_ACP_REJECT_SESSION_LOAD_MESSAGE',
        'CLINE_SESSION_BACKEND_MODE',
    ]

    function vault(open = false): string {
        const root = tempDir('bismuth-acp-conf-vault-')
        dirs.push(root)
        records = root
        pidFile = join(root, 'agent.pid')
        writeFileSync(join(root, 'visible.md'), 'plain\n')
        if (!open) {
            mkdirSync(join(root, 'Private'))
            writeFileSync(join(root, 'Private', 'a.md'), HIDDEN)
        }
        return root
    }

    /** A stand-in agent on PATH that records in the vault made last. */
    function stub(name: string): string {
        const dir = makeAcpFakeAgentStubDir(
            'bismuth-acp-conf-stub-',
            name,
            FAKE_AGENT_SCRIPT,
            pidFile,
        )
        dirs.push(dir)
        // `--version` answers from a file and records no pid. A launch records the hub switch it was
        // given, dies like a failed sandbox when `exit71` exists, and starts late when `slow` does.
        const path = join(dir, name)
        const at = (f: string) => JSON.stringify(join(dir, f))
        writeFileSync(join(dir, 'version'), '3.0.76\n')
        writeFileSync(
            path,
            readFileSync(path, 'utf8')
                .replace('#!/bin/bash\n', `#!/bin/bash\n[ "$1" = "--version" ] && exec cat ${at('version')}\n`)
                .replace(
                    'exec bun run',
                    `echo "$CLINE_SESSION_BACKEND_MODE" >> ${JSON.stringify(join(records, 'modes'))}\n` +
                        `[ -f ${at('exit71')} ] && exit 71\n[ -f ${at('slow')} ] && sleep 2\nexec bun run`,
                ),
        )
        process.env.PATH = `${dir}:${savedPath ?? ''}`
        return dir
    }

    const lines = (f: string) => readEchoLines(f).map(l => l.method)

    beforeEach(() => {
        savedPath = process.env.PATH
        savedClineDir = process.env.CLINE_DIR
        savedEnv = Object.fromEntries(FAKE_ENV.map(k => [k, process.env[k]]))
        dirs = []
        records = pidFile = ''
        process.env.FAKE_ACP_MODEL_SHAPE = 'new'
    })

    afterEach(async () => {
        for (const [b, id] of chatIds.splice(0)) CHAT_BACKENDS[b].closeChat(id)
        if (existsSync(pidFile)) {
            const n = Number(readFileSync(pidFile, 'utf8').trim())
            if (n > 0) spawned.push(n)
        }
        const alive = await waitProcessesGone(spawned.splice(0))
        if (savedPath === undefined) delete process.env.PATH
        else process.env.PATH = savedPath
        if (savedClineDir === undefined) delete process.env.CLINE_DIR
        else process.env.CLINE_DIR = savedClineDir
        for (const [k, v] of Object.entries(savedEnv))
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
        for (const d of dirs) rmSync(d, { recursive: true, force: true })
        if (alive.length) throw new Error(`fake agent pid(s) ${alive.join(', ')} survived closeChat`)
    }, 30_000)

    async function firstTurn(root: string, id: string) {
        const col = makeChatFrameCollector(24_000)
        chatIds.push(['cline', id])
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
        await col.waitFor(f => f.type === 'done')
        return col
    }

    const doneCount = (c: { frames: { type: string }[] }) =>
        c.frames.filter(f => f.type === 'done').length

    onHeld('a hidden-set change replaces the process and loads the same session before the prompt', async () => {
        const root = vault()
        const echo = join(root, 'echo.jsonl')
        process.env.FAKE_ACP_ECHO_FILE = echo
        process.env.FAKE_ACP_REPLAY_ON_LOAD = '1'
        process.env.CLINE_DIR = join(stub('cline'), 'cline-home')
        const id = 'acp-conf-swap-' + Date.now()
        const col = await firstTurn(root, id)
        const pid1 = Number(readFileSync(pidFile, 'utf8').trim())
        spawned.push(pid1)
        const sessionFrame = col.frames.find(f => f.type === 'session')
        CHAT_BACKENDS.cline.setModel(id, 'fake-model-y')
        CHAT_BACKENDS.cline.setEffort?.(id, 'High')
        await new Promise(r => setTimeout(r, 300))

        writeFileSync(join(root, 'Private', 'b.md'), HIDDEN)
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'again' })
        await waitForCondition(() => doneCount(col) >= 2, 20_000, 'a second done')

        const pid2 = Number(readFileSync(pidFile, 'utf8').trim())
        spawned.push(pid2)
        expect(pid2).not.toBe(pid1)
        expect(pidAlive(pid1)).toBe(false)
        expect(col.frames.some(f => f.type === 'error')).toBe(false)
        const m = lines(echo)
        const second = m.indexOf('initialize', m.indexOf('session/prompt'))
        expect(second).toBeGreaterThan(0)
        const tail = m.slice(second)
        expect(tail.indexOf('session/load')).toBeGreaterThan(0)
        expect(tail.indexOf('session/load')).toBeLessThan(tail.indexOf('session/prompt'))
        expect(m.filter(x => x === 'session/new').length).toBe(1)
        const load = readEchoLines(echo).find(l => l.method === 'session/load')
        expect((load!.params as { sessionId?: string }).sessionId).toBe(
            (sessionFrame as { sessionId: string }).sessionId,
        )
        // Model and effort are put back on the new process.
        const afterLoad = readEchoLines(echo).slice(m.indexOf('session/load'))
        const values = afterLoad
            .filter(l => l.method === 'session/set_config_option')
            .map(l => (l.params as { value?: string }).value)
        expect(values).toContain('fake-model-y')
        expect(values).toContain('High')
        // The replayed history is not recorded a second time.
        const seen = CHAT_BACKENDS.cline
            .transcriptLog!(id)!
            .frames.filter(f => f.type === 'user-message')
            .map(f => (f as { text: string }).text)
        expect(seen).toEqual(['hello', 'again'])
    }, 60_000)

    onHeld('a session the new process cannot load ends the turn and sends it nothing', async () => {
        const root = vault()
        const echo = join(root, 'echo.jsonl')
        process.env.FAKE_ACP_ECHO_FILE = echo
        process.env.CLINE_DIR = join(stub('cline'), 'cline-home')
        const id = 'acp-conf-noload-' + Date.now()
        const col = await firstTurn(root, id)
        spawned.push(Number(readFileSync(pidFile, 'utf8').trim()))
        process.env.FAKE_ACP_REJECT_SESSION_LOAD = '1'
        process.env.FAKE_ACP_REJECT_SESSION_LOAD_CODE = '-32000'
        process.env.FAKE_ACP_REJECT_SESSION_LOAD_MESSAGE = 'no such session'
        writeFileSync(join(root, 'Private', 'b.md'), HIDDEN)
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'again' })
        await waitForCondition(() => doneCount(col) >= 2, 20_000, 'a second done')
        spawned.push(Number(readFileSync(pidFile, 'utf8').trim()))
        const err = col.frames.filter(f => f.type === 'error')
        expect(err.length).toBe(1)
        expect((err[0] as { message: string }).message).toContain('could not reload')
        expect((err[0] as { message: string }).message).not.toContain('exited unexpectedly')
        expect(lines(echo).filter(x => x === 'session/prompt').length).toBe(1)
    }, 60_000)

    /** A chat that answered once, with its echo file, then a second message sent after the vault hides
     *  one more file: resolves once the replacement process has started. */
    async function changeHiddenSet(id: string, mark: 'slow' | 'exit71') {
        const root = vault()
        const echo = join(root, 'echo.jsonl')
        process.env.FAKE_ACP_ECHO_FILE = echo
        const bin = stub('cline')
        process.env.CLINE_DIR = join(bin, 'cline-home')
        const col = await firstTurn(root, id)
        const pid1 = Number(readFileSync(pidFile, 'utf8').trim())
        spawned.push(pid1)
        writeFileSync(join(bin, mark), '')
        writeFileSync(join(root, 'Private', 'b.md'), HIDDEN)
        const send = (text: string) =>
            CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: root, sink: col.sink, text })
        send('again')
        const pid = () => Number(readFileSync(pidFile, 'utf8').trim())
        await waitForCondition(() => pid() > 0 && pid() !== pid1, 15_000, 'the replacement process')
        spawned.push(pid())
        return { col, echo, send, unmark: () => rmSync(join(bin, mark)) }
    }

    const prompts = (echo: string) =>
        readEchoLines(echo)
            .filter(l => l.method === 'session/prompt')
            .map(l => JSON.stringify(l.params))

    onHeld('Stop while the process is replaced ends the turn unsent, and the chat stays open', async () => {
        const id = 'acp-conf-stop-' + Date.now()
        const { col, echo, send } = await changeHiddenSet(id, 'slow')
        CHAT_BACKENDS.cline.abortTurn?.(id)
        send('third')
        await waitForCondition(() => doneCount(col) >= 3, 20_000, 'the stopped turn and the next one')
        expect(prompts(echo).length).toBe(2)
        expect(prompts(echo)[1]).toContain('third')
        expect(prompts(echo).join()).not.toContain('again')
        const results = col.frames.filter(f => f.type === 'result') as { isError: boolean }[]
        expect(results.map(f => f.isError)).toEqual([false, false, false])
        // Past the 8 s after which a Stop that went unanswered kills the agent.
        await new Promise(r => setTimeout(r, 9000))
        expect(CHAT_BACKENDS.cline.hasSession(id)).toBe(true)
        expect(col.frames.some(f => f.type === 'error')).toBe(false)
    }, 60_000)

    onHeld('a model picked while the process is replaced is set on the new one', async () => {
        const id = 'acp-conf-pick-' + Date.now()
        const { col, echo } = await changeHiddenSet(id, 'slow')
        CHAT_BACKENDS.cline.setModel(id, 'fake-model-y')
        await waitForCondition(() => doneCount(col) >= 2, 20_000, 'a second done')
        const seen = readEchoLines(echo)
        const load = seen.findIndex(l => l.method === 'session/load')
        const pick = seen.findIndex(
            l => l.method === 'session/set_config_option' &&
                (l.params as { value?: string }).value === 'fake-model-y',
        )
        expect(load).toBeGreaterThan(0)
        expect(pick).toBeGreaterThan(load)
        expect(pick).toBeLessThan(seen.findLastIndex(l => l.method === 'session/prompt'))
        const manifest = CHAT_BACKENDS.cline
            .transcriptLog!(id)!
            .header.find(f => f.type === 'manifest') as { manifest: { model: string } }
        expect(manifest.manifest.model).toBe('fake-model-y')
    }, 60_000)

    test('a sandbox that cannot start is reported as a refusal, not as an exit', async () => {
        const root = vault()
        const bin = stub('cline')
        process.env.CLINE_DIR = join(bin, 'cline-home')
        writeFileSync(join(bin, 'exit71'), '')
        const id = 'acp-conf-71-' + Date.now()
        const col = makeChatFrameCollector(20_000)
        chatIds.push(['cline', id])
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
        const err = await col.waitFor(f => f.type === 'error')
        expect(err).toMatchObject({ code: 'visibility-refused', binary: 'cline' })
        await waitForCondition(() => !CHAT_BACKENDS.cline.hasSession(id), 5_000, 'the session to close')
        expect(col.frames.filter(f => f.type === 'error').length).toBe(1)
    }, 30_000)

    onHeld('a sandbox that cannot start during a replacement refuses the turn, and the next one tries again', async () => {
        const id = 'acp-conf-swap71-' + Date.now()
        const { col, echo, send, unmark } = await changeHiddenSet(id, 'exit71')
        await waitForCondition(() => doneCount(col) >= 2, 20_000, 'a second done')
        const errors = () => col.frames.filter(f => f.type === 'error')
        expect(errors()).toMatchObject([{ code: 'visibility-refused', binary: 'cline' }])
        expect(CHAT_BACKENDS.cline.hasSession(id)).toBe(true)
        expect(prompts(echo).length).toBe(1)
        unmark()
        send('third')
        await waitForCondition(() => doneCount(col) >= 3, 20_000, 'a third done')
        expect(errors().length).toBe(1)
        expect(prompts(echo)[1]).toContain('third')
    }, 60_000)

    onHeld('cline runs its tools in its own process whatever the user set in a vault that hides files, and keeps the user\'s setting in an open one', async () => {
        process.env.CLINE_SESSION_BACKEND_MODE = 'hub'
        for (const open of [false, true]) {
            const root = vault(open)
            const bin = stub('cline')
            process.env.CLINE_DIR = join(bin, 'cline-home')
            await firstTurn(root, `acp-conf-hub-${open}-${Date.now()}`)
            spawned.push(Number(readFileSync(pidFile, 'utf8').trim()))
            expect(readFileSync(join(root, 'modes'), 'utf8')).toBe(open ? 'hub\n' : 'local\n')
        }
    }, 60_000)

    onHeld('a chat whose vault gains a hidden file mid-chat gets the local mode on its swapped process', async () => {
        delete process.env.CLINE_SESSION_BACKEND_MODE
        const root = vault(true)
        const bin = stub('cline')
        process.env.CLINE_DIR = join(bin, 'cline-home')
        const id = 'acp-conf-midhub-' + Date.now()
        const col = await firstTurn(root, id)
        spawned.push(Number(readFileSync(pidFile, 'utf8').trim()))
        mkdirSync(join(root, 'Private'))
        writeFileSync(join(root, 'Private', 'a.md'), HIDDEN)
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'again' })
        await waitForCondition(() => doneCount(col) >= 2, 20_000, 'a second done')
        spawned.push(Number(readFileSync(pidFile, 'utf8').trim()))
        expect(readFileSync(join(root, 'modes'), 'utf8')).toBe('\nlocal\n')
    }, 60_000)

    onHeld('a cline older than the one tested is refused in a vault that hides files, and never spawned', async () => {
        const root = vault()
        const bin = stub('cline')
        process.env.CLINE_DIR = join(bin, 'cline-home')
        writeFileSync(join(bin, 'version'), '3.0.75\n')
        const id = 'acp-conf-old-' + Date.now()
        const col = makeChatFrameCollector(20_000)
        chatIds.push(['cline', id])
        CHAT_BACKENDS.cline.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
        const err = await col.waitFor(f => f.type === 'error')
        expect(err).toMatchObject({ code: 'visibility-refused' })
        expect((err as { message: string }).message).toContain('Update Cline')
        expect(existsSync(pidFile)).toBe(false)
    }, 30_000)

    /** A `gemini` stub that records each launch's pid and what the hidden file looked like to it. A
     *  launch with the first spelling exits at once; `failBoth` makes the fallback spelling exit too. */
    function geminiStub(root: string, failBoth = false) {
        const hidden = join(root, 'Private', 'a.md')
        const dir = tempDir('bismuth-acp-conf-gemini-')
        dirs.push(dir)
        const log = join(root, 'reads.log')
        const pids = join(root, 'launch-pids.log')
        const bin = join(dir, 'gemini')
        writeFileSync(
            bin,
            `#!/bin/bash\necho $$ >> ${JSON.stringify(pids)}\n` +
                `if cat ${JSON.stringify(hidden)} >/dev/null 2>&1; then echo READ >> ${JSON.stringify(log)}; else echo DENIED >> ${JSON.stringify(log)}; fi\n` +
                `[ "$1" = "--experimental-acp" ] && exit 1\n` +
                (failBoth ? 'exit 1\n' : '') +
                `exec bun run ${JSON.stringify(FAKE_AGENT_SCRIPT)} "$@"\n`,
        )
        chmodSync(bin, 0o755)
        process.env.PATH = `${dir}:${savedPath ?? ''}`
        const reads = () =>
            existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
        const launched = () =>
            existsSync(pids)
                ? readFileSync(pids, 'utf8').trim().split('\n').map(Number)
                : []
        return { reads, launched }
    }

    onHeld('a launch whose first arguments fail runs under the confinement with the fallback ones, and leaves no process behind', async () => {
        const root = vault()
        const { reads, launched } = geminiStub(root)
        const id = 'acp-conf-retry-' + Date.now()
        const col = makeChatFrameCollector(24_000)
        chatIds.push(['gemini', id])
        CHAT_BACKENDS.gemini.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
        // The first launch exits at once (a CLI that does not know the flag), so the driver spawns the
        // fallback spelling, which answers the message.
        await col.waitFor(f => f.type === 'done')
        const [first, second] = launched()
        spawned.push(first!, second!)
        expect(launched().length).toBe(2)
        expect(reads()).toEqual(['DENIED', 'DENIED'])
        expect(col.frames.some(f => f.type === 'error')).toBe(false)
        expect(
            col.frames.some(f => f.type === 'assistant-text' && f.text.includes(FAKE_TURN_TEXT)),
        ).toBe(true)
        expect(CHAT_BACKENDS.gemini.hasSession(id)).toBe(true)
        expect(pidAlive(first!)).toBe(false)
        expect(pidAlive(second!)).toBe(true)
        CHAT_BACKENDS.gemini.closeChat(id)
        expect(await waitProcessesGone([first!, second!])).toEqual([])
    }, 40_000)

    onHeld('a launch whose both argument sets fail ends the message with one error and no result, with no process left', async () => {
        const root = vault()
        const { launched } = geminiStub(root, true)
        const id = 'acp-conf-bothfail-' + Date.now()
        const col = makeChatFrameCollector(24_000)
        chatIds.push(['gemini', id])
        CHAT_BACKENDS.gemini.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
        await col.waitFor(f => f.type === 'error')
        await waitForCondition(() => !CHAT_BACKENDS.gemini.hasSession(id), 5_000, 'the session to close')
        await new Promise(r => setTimeout(r, 500))
        spawned.push(...launched())
        expect(launched().length).toBe(2)
        expect(col.frames.filter(f => f.type === 'error').length).toBe(1)
        expect(col.frames.filter(f => f.type === 'result').length).toBe(0)
        expect(doneCount(col)).toBe(0)
        expect(await waitProcessesGone(launched())).toEqual([])
    }, 40_000)

    onHeld('Stop while the retry starts ends the message once and leaves no process', async () => {
        const root = vault()
        const { launched } = geminiStub(root)
        const dir = dirs[dirs.length - 1]!
        // The fallback launch starts late, so Stop lands while it is the live process.
        const bin = join(dir, 'gemini')
        writeFileSync(
            bin,
            readFileSync(bin, 'utf8').replace('exec bun run', 'sleep 3\nexec bun run'),
        )
        const id = 'acp-conf-retrystop-' + Date.now()
        const col = makeChatFrameCollector(24_000)
        chatIds.push(['gemini', id])
        CHAT_BACKENDS.gemini.sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
        await waitForCondition(() => launched().length >= 2, 15_000, 'the fallback launch')
        CHAT_BACKENDS.gemini.abortTurn?.(id)
        await waitForCondition(() => !CHAT_BACKENDS.gemini.hasSession(id), 5_000, 'the session to close')
        spawned.push(...launched())
        expect(await waitProcessesGone(launched())).toEqual([])
        await new Promise(r => setTimeout(r, 1500))
        expect(launched().length).toBe(2)
        expect(doneCount(col)).toBe(1)
        expect(col.frames.some(f => f.type === 'error')).toBe(false)
    }, 40_000)

    test('openclaw and the two adapters refuse a restricted vault without spawning', async () => {
        const root = vault()
        for (const [backend, bin] of [
            ['openclaw', 'openclaw'],
            ['claude-code-acp', 'npx'],
            ['codex-acp', 'npx'],
        ] as const) {
            rmSync(pidFile, { force: true })
            stub(bin)
            const id = `acp-conf-refuse-${backend}-${Date.now()}`
            const col = makeChatFrameCollector(10_000)
            chatIds.push([backend, id])
            CHAT_BACKENDS[backend].sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
            const f = await col.waitFor(x => x.type === 'error')
            expect(f).toMatchObject({ code: 'visibility-refused' })
            expect(existsSync(pidFile)).toBe(false)
            expect(CHAT_BACKENDS[backend].hasSession(id)).toBe(false)
        }
    }, 30_000)

    test('an adapter spawns as before in a vault that hides nothing', async () => {
        const root = vault(true)
        stub('npx')
        const id = 'acp-conf-open-' + Date.now()
        const col = makeChatFrameCollector(24_000)
        chatIds.push(['claude-code-acp', id])
        CHAT_BACKENDS['claude-code-acp'].sendMessage({ chatId: id, cwd: root, sink: col.sink, text: 'hello' })
        await col.waitFor(f => f.type === 'done')
        spawned.push(Number(readFileSync(pidFile, 'utf8').trim()))
        expect(col.frames.some(f => f.type === 'error')).toBe(false)
    }, 40_000)
})
