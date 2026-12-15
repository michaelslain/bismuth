// Task 4 of the offline-integration-testing plan: prove that a REAL `opencode` binary, driven
// through Bismuth's OWN opencode chat driver (core/src/chatProviders/opencode.ts, via the
// CHAT_BACKENDS registry chat.ts's WS layer also dispatches through), completes a turn against the
// local mock LLM server (core/test/support/mockLlm.ts) with ZERO calls against any real provider
// account. Mirrors claudeMocked.test.ts's shape (Task 3): runs by default in `bun test core`, skips
// only when the `opencode` binary itself is missing — a missing-BINARY skip, never a missing-account
// skip.
//
// TWO REAL DRIVER QUIRKS FOUND THIS TASK (both load-bearing for this test's shape — see
// backendEnv.ts's `opencode` case comment for the full write-up):
//
// 1. SERVER-MODE MODEL SELECTION: a fresh opencode chat's `s.model` starts unset, and Bismuth's
//    server-mode session.prompt call then omits `model` from the request entirely — the server
//    falls back to whatever model THIS MACHINE's own opencode last had active (reproduced live: on
//    the research machine, that's a real Moonshot/Zen provider from prior real usage), NOT this
//    mapping's `OPENCODE_CONFIG_CONTENT`-declared default. Verified by /metrics: a sendMessage with
//    no prior setModel() call produced a `result`/`done` pair but ZERO hits on the mock. The fix:
//    open the session, wait for the "models" frame (proving the handshake completed), THEN call
//    `setModel(chatId, "mock/mock")` BEFORE the first sendMessage — exactly what a real chat header's
//    model picker does on a fresh tab, so this isn't a test-only workaround, it's the normal flow.
//
// 2. SERVER-MODE EVENT-STREAM RACE AT ZERO LATENCY: opencode's server mode gets real-time deltas off
//    a global `GET /event` SSE subscription. A mock that replies INSTANTLY (aimock's default
//    latency: 0ms) can complete the whole exchange before that subscription is fully attached —
//    reproduced live: a turn that hit the mock twice per /metrics still produced ZERO assistant-text
//    frames. A small `--latency` value (mockLlm.ts's `extraArgs`, added this task) gives the
//    subscription time to attach first; 40ms reliably produced one clean assistant-text frame in
//    repeated live runs. This is a mock-server pacing fix, NOT a driver change — no production files
//    were touched for this task.
//
// FIXED — THE LOST REPLY (was a ~1-in-3 flake in this file, now a real bug fixed in the driver).
//
// This file used to fail roughly one run in three, and the note here blamed the per-session SSE
// listener "not being live" before `session.prompt()`. That diagnosis was WRONG, and is retracted:
// the global event subscription is awaited inside `ensureOpencodeServer` before any handle is
// handed out, and `registerOpencodeServerListener` is synchronous and runs before the prompt call.
// The listener was always live.
//
// The ACTUAL mechanism, found by instrumenting event dispatch (logging every event's session id and
// whether a listener matched): server mode has TWO INDEPENDENT CHANNELS — the blocking HTTP
// `session.prompt()` call, and the ONE global SSE stream the deltas ride on, consumed by a detached
// loop (`consumeEvents`). Nothing orders those against each other. `runTurnServer` tore its
// listener down in a `finally` the instant the HTTP response landed, so every delta still in flight
// was dropped on the floor. `result`/`done`/`title` still fired because those are emitted directly
// rather than off the stream — which is exactly the reported symptom: a turn that completes
// normally, with zero `assistant-text`. The instrumentation showed 6 of 15 `message.part.updated`
// events arriving with NO listener registered, on EVERY run, passing ones included.
//
// This was never a test problem. A real user on opencode server mode could watch a chat answer and
// render nothing.
//
// THE FIX (core/src/chatProviders/opencodeTranslate.ts's `reconcileOpencodeFinalParts`, called from
// `runTurnServer` before `result`/`done`): the HTTP response returns `{ info, parts }` — the
// complete final message — so the turn now reconciles what the stream actually delivered against
// that authoritative copy and emits any missing remainder. De-duped through the same `unseenSuffix`
// primitive the settled-snapshot path uses, so a fully-streamed turn reconciles to zero frames and
// nothing is ever printed twice. Deterministic: no timing margin, no `--latency` dependence. The
// stream is now purely a latency optimisation — it makes text appear sooner, it is not the source
// of truth. Verified with 16 consecutive green runs of this file (~1-in-700 by chance at the old
// rate). The `--latency 40` in setup() below is retained as mock-server pacing for finding #2's
// separate concern, not as a workaround for this.
//
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { whichBinary } from '../../src/claudeWhich'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import {
    runningOpencodeServerPids,
    stopAllOpencodeServers,
} from '../../src/chatProviders/opencode/opencodeServer'
import { backendMockEnv } from '../support/backendEnv'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { startMockLlm, type MockLlmHandle } from '../support/mockLlm'
import { useTempHome } from '../support/tempHome'
import { shouldRunSlowTests } from '../slowGate'
import { tempDir } from '../tempDirs'

// The opencode this file starts runs on a home of its own, never the person's.
useTempHome()

const HAS_OPENCODE = whichBinary('opencode') !== null
// Gated on the binary existing and on the slow-suite opt-out (this spawns a REAL agent binary).
// NO LONGER QUARANTINED: the ~1-in-3 flake this file documented was a real product bug, now fixed —
// see the "LOST REPLY" note below and reconcileOpencodeFinalParts in ../../src/chatProviders/
// opencodeTranslate.ts.
const describeOrSkip =
    HAS_OPENCODE && shouldRunSlowTests(process.env) ? describe : describe.skip

if (!HAS_OPENCODE) {
    // eslint-disable-next-line no-console
    console.warn(
        '[opencodeMocked.test] skipped — the `opencode` CLI is not installed on this machine (nothing to drive).',
    )
}

/** Every opencode server process of any kind: the v1 shared `serve --port 0`, a v2 run's private
 *  `serve --stdio`, and the v2 per-user background `serve --service` a call without `--standalone`
 *  starts (detached, PPID 1). afterAll requires that none this file started outlives it. */
const ANY_OPENCODE_SERVE_PATTERN = 'opencode.*serve'

/** PIDs of the opencode server processes matching `pattern`: read only, to prove none outlives the
 *  file. Best effort: `pgrep` missing/erroring yields [] rather than throwing. */
function opencodeServePids(pattern = ANY_OPENCODE_SERVE_PATTERN): string[] {
    try {
        const r = Bun.spawnSync(['pgrep', '-f', pattern])
        if (r.exitCode !== 0) return []
        return r.stdout
            .toString()
            .split('\n')
            .map(s => s.trim())
            .filter(Boolean)
    } catch {
        return []
    }
}

/** True iff `pid`'s environment (`ps eww`, readable for the user's own processes on macOS and
 *  Linux) names any of `dirs`. Best effort: a `ps` hiccup yields false. */
function carriesAnyDir(pid: string, dirs: readonly string[]): boolean {
    try {
        const r = Bun.spawnSync(['ps', 'eww', '-o', 'command=', '-p', pid])
        if (r.exitCode !== 0) return false
        const env = r.stdout.toString()
        return dirs.some(d => env.includes(d))
    } catch {
        return false
    }
}

/** True iff a process with this pid currently exists, checked by pid. `kill(pid, 0)` sends no signal —
 *  it only probes whether the pid exists and whether we have permission to signal it. `ESRCH` means
 *  gone; `EPERM` means it exists but isn't ours to signal (treated as "still alive", never silently
 *  assumed dead). */
function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        return (e as NodeJS.ErrnoException)?.code === 'EPERM'
    }
}

/** Stops the process `pid` and confirms it is gone: SIGTERM, a bounded poll for exit, then SIGKILL, the
 *  grace-then-escalate shape core/src/chatProviders/acp/driver.ts's `killWithEscalation` uses. `pid` is
 *  one `runningOpencodeServerPids` returned, a server this file's own chat started, so no other
 *  opencode process is a candidate. */
async function killAndConfirmDead(
    pid: number,
    graceMs = 3000,
    pollMs = 50,
): Promise<boolean> {
    try {
        process.kill(pid, 'SIGTERM')
    } catch {
        return true // already gone before we even signaled it
    }
    const termDeadline = Date.now() + graceMs
    while (Date.now() < termDeadline) {
        if (!pidAlive(pid)) return true
        await new Promise(r => setTimeout(r, pollMs))
    }
    if (!pidAlive(pid)) return true
    try {
        process.kill(pid, 'SIGKILL')
    } catch {
        return true // exited between the last poll and this call
    }
    const killDeadline = Date.now() + 1000
    while (Date.now() < killDeadline) {
        if (!pidAlive(pid)) return true
        await new Promise(r => setTimeout(r, pollMs))
    }
    return !pidAlive(pid)
}

describeOrSkip(
    'the real opencode CLI, driven through chatProviders/opencode.ts, against a mock LLM (zero account API calls)',
    () => {
        const ENV_KEYS = [
            'OPENCODE_CONFIG_CONTENT',
            'XDG_CONFIG_HOME',
            'XDG_DATA_HOME',
            'XDG_CACHE_HOME',
            'XDG_STATE_HOME',
        ] as const
        // Snapshotted BEFORE anything that can fail/reject (startMockLlm) — a code-review finding on this
        // task: populating this AFTER an await that can throw leaves it empty, and afterAll's restore loop
        // then unconditionally `delete`s every ENV_KEY from the shared `bun test` process, including a
        // developer's real ANTHROPIC_*/XDG_* vars this test never touched.
        const savedEnv: Partial<
            Record<(typeof ENV_KEYS)[number], string | undefined>
        > = {}
        for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
        let mock: MockLlmHandle | undefined
        const chatIds: string[] = []
        // Persists across the whole file (unlike chatIds, which afterEach splices empty every test): set
        // true the moment any test opens a real opencode chat. If one did, a shared `opencode serve` must
        // exist, so afterAll finding no pid to stop is itself a bug, not a benign no-op.
        let anyChatOpened = false
        const tempDirs: string[] = []
        // Separate from tempDirs (cleaned per-test in afterEach): the shared, process-lifetime `opencode
        // serve` singleton (see the FINDING below) only reads XDG_*_HOME at the moment IT spawns — setup()
        // is idempotent (see its own comment) and this file now has more than one test, so these dirs are
        // created exactly once, by the FIRST test, and the ALREADY-RUNNING shared server keeps using them
        // for as long as it lives, which is this whole bun:test process (see the FINDING below — its own
        // exit handler never fires under `bun test`). Deleting them after the FIRST test's afterEach (as
        // tempDirs' per-test afterEach would) 404s the server's own storage: reproduced live, a SECOND
        // test's session.create() fails with `{code:"spawn", message:"The opencode server could not start
        // a session."}` once rm -rf'd out from under a server still expecting them to exist. Cleaned up
        // only in afterAll, once nothing in this file can still be depending on the shared server.
        const xdgDirs: string[] = []
        // chatProviders/opencode.ts spawns a process-lifetime `opencode serve` the first time a chat opens;
        // its own `process.on('exit')` stop never fires under `bun test`, so afterAll stops every server
        // this process started, by the pid `runningOpencodeServerPids` lists, never by matching a name.
        // The servers running before this file starts are the only ones its leak check ignores.
        const anyServeBefore = new Set(opencodeServePids())

        async function newTempDir(
            prefix = 'bismuth-opencode-mocked-',
        ): Promise<string> {
            const dir = tempDir(prefix)
            tempDirs.push(dir)
            return dir
        }

        /** Like newTempDir, but tracked in xdgDirs (survives every afterEach, cleaned only in afterAll) —
         *  see xdgDirs' own comment for why an XDG_*_HOME dir must outlive the single test that created it. */
        async function newXdgTempDir(prefix: string): Promise<string> {
            const dir = tempDir(prefix)
            xdgDirs.push(dir)
            return dir
        }

        // IDEMPOTENT AND ALL-OR-NOTHING — this file now has more than one test, and each calls setup() at
        // its own start. `setupOnce ??= doSetup()` latches on the PROMISE, not on a side effect of the
        // first statement: an `if (mock) return` guard checked before `mock` is actually assigned would
        // let a LATER test proceed into a half-initialized environment (e.g. the mock server up but the
        // XDG redirection below not yet applied) if some await after the first one throws. `??=`
        // guarantees every caller gets the exact same outcome (success or rejection) as whichever call
        // actually ran doSetup(), and never re-runs it. Without the guard at all, a second call reassigns
        // `mock` (a single `let`), orphaning the FIRST mock LLM server (afterAll's `mock?.stop()` only
        // ever stops the LATEST one) — reproduced live as one leaked `aimock` process (PPID 1) per run. It
        // also means every XDG dir below is now genuinely created only once, matching the shared
        // opencode-serve singleton's own actual lifetime (see xdgDirs' comment) rather than being
        // recreated-and-ignored on every later call.
        let setupOnce: Promise<void> | undefined
        function setup(): Promise<void> {
            return (setupOnce ??= doSetup())
        }

        async function doSetup(): Promise<void> {
            // --latency 40: see this file's header, finding #2 — a zero-latency reply can beat opencode
            // server mode's own event-stream subscription.
            mock = await startMockLlm(undefined, ['--latency', '40'])
            const mockEnv = backendMockEnv('opencode', mock.url)
            for (const [k, v] of Object.entries(mockEnv)) process.env[k] = v
            // STATE ISOLATION (code-review finding): OPENCODE_CONFIG_CONTENT overrides opencode's config,
            // not its STORED CREDENTIALS (`~/.local/share/opencode/auth.json`) — verified live that
            // XDG_DATA_HOME/XDG_CONFIG_HOME/XDG_CACHE_HOME/XDG_STATE_HOME genuinely redirect opencode's
            // storage (a real `opencode auth list` under a fresh XDG_DATA_HOME reports zero credentials,
            // vs this machine's own real Moonshot/Zen providers with the defaults). Without this, the ONLY
            // thing preventing a real billed call on a machine with prior real opencode usage is that
            // setModel("mock/mock") below runs before sendMessage — real, but call-ordering-only, with no
            // backstop if that ordering ever regresses. With this, there is no real provider to fall back
            // to even if it did: re-verified live that a turn still completes correctly against the mock
            // with all four redirected (the "auth" ChatFrame reports zero providers, "assistant-text" is
            // still the fixture's exact "Hello!").
            process.env.XDG_CONFIG_HOME = await newXdgTempDir(
                'bismuth-opencode-xdgconfig-',
            )
            process.env.XDG_DATA_HOME = await newXdgTempDir(
                'bismuth-opencode-xdgdata-',
            )
            process.env.XDG_CACHE_HOME = await newXdgTempDir(
                'bismuth-opencode-xdgcache-',
            )
            process.env.XDG_STATE_HOME = await newXdgTempDir(
                'bismuth-opencode-xdgstate-',
            )
            // RESIDUAL HAZARD, noted rather than fixed (flagged on re-review, no fix needed today): these
            // XDG vars only affect a FRESH `opencode serve` spawn. chatProviders/opencodeServer.ts's shared
            // server is PROCESS-LIFETIME (one `live` singleton reused for the rest of this core process —
            // see this file's header, finding #2, and opencodeServer.ts's own module doc comment) — if any
            // OTHER test file in the same `bun test` process ever opens an opencode chat BEFORE this file's
            // (idempotent, so effectively single) setup() call runs, that earlier chat's
            // `ensureOpencodeServer()` call would have already spawned the shared server with THAT call's
            // env (real XDG dirs, not these), and this test would then be handed the SAME already-running
            // server instead of a fresh isolated one. No such file exists in this suite today (this is the
            // only one that drives a real opencode turn), so it's not live risk right now — but a future
            // opencode test file MUST open its first chat only after its own XDG redirection is in place,
            // and should not assume it starts the shared server fresh.
        }

        afterAll(async () => {
            for (const k of ENV_KEYS) {
                if (savedEnv[k] === undefined) delete process.env[k]
                else process.env[k] = savedEnv[k]
            }
            await mock?.stop()
            // Every server this process started, by exact pid, stopped and confirmed gone.
            const started = runningOpencodeServerPids()
            stopAllOpencodeServers()
            const survivors: string[] = []
            let killedCount = 0
            for (const pid of started) {
                const dead = await killAndConfirmDead(pid)
                if (dead) killedCount++
                else survivors.push(String(pid))
            }
            // No opencode server of ANY kind this file started may outlive it, including a v2
            // `serve --service` daemon (PPID 1, so it is not in the list above). Every v2 call carries
            // `--standalone`, whose private server exits with the call; a call without it leaves the
            // daemon behind. A server is this file's when its env names one
            // of this file's XDG dirs, so a server the user starts meanwhile is never counted.
            // Checked BEFORE the dirs go: a daemon whose state dir is deleted exits by itself, which would
            // hide the leak. Polled briefly: a private server exits a moment after its client. A leaked
            // server is asserted on below, never stopped by name.
            let leaked: string[] = []
            for (let i = 0; i < 15; i++) {
                leaked = opencodeServePids().filter(
                    pid =>
                        !anyServeBefore.has(pid) && carriesAnyDir(pid, xdgDirs),
                )
                if (!leaked.length) break
                await new Promise(r => setTimeout(r, 200))
            }
            // Cleaned up LAST, after the servers this file started have been stopped above; see xdgDirs'
            // own comment for why these can't be removed any earlier.
            for (const dir of xdgDirs.splice(0)) {
                await rm(dir, { recursive: true, force: true }).catch(() => {})
            }
            // Run last (after the cleanup above, so a failure never skips the temp-dir cleanup): a pid
            // still alive after SIGTERM and SIGKILL fails the file.
            expect(survivors).toEqual([])
            if (anyChatOpened) expect(killedCount).toBeGreaterThanOrEqual(1)
            expect(leaked).toEqual([])
            // Room for the leak poll plus SIGTERM/SIGKILL confirmation, past bun's 5s hook default.
        }, 30_000)

        afterEach(async () => {
            for (const id of chatIds.splice(0))
                CHAT_BACKENDS.opencode.closeChat(id)
            for (const dir of tempDirs.splice(0)) {
                await rm(dir, { recursive: true, force: true }).catch(() => {})
            }
        })

        test("a turn sent through CHAT_BACKENDS.opencode returns the fixture's exact text, then terminates with result + done", async () => {
            await setup()

            const cwd = await newTempDir()
            const chatId = 'opencode-mocked-' + Date.now()
            chatIds.push(chatId)
            anyChatOpened = true
            const { sink, frames, waitFor } = makeChatFrameCollector()

            CHAT_BACKENDS.opencode.openSession({
                chatId,
                cwd,
                sink,
            })
            // Finding #1 (this file's header): a fresh session must pick the mock's model EXPLICITLY —
            // opencode server mode does not consult OPENCODE_CONFIG_CONTENT's default `model` field for a
            // session's first turn. Waiting for "models" proves the handshake (initialize + session
            // create) actually completed before we touch setModel.
            await waitFor(f => f.type === 'models')
            CHAT_BACKENDS.opencode.setModel(chatId, 'mock/mock')

            CHAT_BACKENDS.opencode.sendMessage({
                chatId,
                cwd,
                sink,
                text: 'hello',
            })

            const assistantText = await waitFor(
                f => f.type === 'assistant-text',
            )
            expect(assistantText.type).toBe('assistant-text')
            if (assistantText.type === 'assistant-text') {
                // Can only have come from the local fixture (core/test/fixtures/llm/basic-turn.json) — no
                // real model replies to "hello" with the literal string "Hello!" verbatim, and the mock is
                // the only thing OPENCODE_CONFIG_CONTENT's custom provider baseURL points at.
                expect(assistantText.text).toBe('Hello!')
            }

            const done = await waitFor(f => f.type === 'done')
            expect(done.type).toBe('done')

            const resultIdx = frames.findIndex(f => f.type === 'result')
            const doneIdx = frames.findIndex(f => f.type === 'done')
            expect(resultIdx).toBeGreaterThanOrEqual(0)
            expect(doneIdx).toBeGreaterThan(resultIdx)
            const resultFrame = frames[resultIdx]
            if (resultFrame.type === 'result') {
                expect(resultFrame.isError).toBe(false)
                // the mock's fixture costs nothing, and a free turn reports no cost (opencodeTurnCost)
                expect(resultFrame.costUsd).toBeNull()
            }
        }, 60_000)

        test('a multi-word prompt reaches the model exactly as typed', async () => {
            // Server mode posts the prompt as JSON; run mode puts it on stdin, because opencode 2's
            // `run` shell-quotes a whitespace-bearing message argument (the model would read
            // `"say hello to me"` with literal quotes). The mock's request journal shows what the
            // model actually received.
            await setup()

            const cwd = await newTempDir()
            const chatId = 'opencode-mocked-words-' + Date.now()
            chatIds.push(chatId)
            anyChatOpened = true
            const { sink, waitFor } = makeChatFrameCollector()
            CHAT_BACKENDS.opencode.openSession({ chatId, cwd, sink })
            await waitFor(f => f.type === 'models')
            CHAT_BACKENDS.opencode.setModel(chatId, 'mock/mock')

            const text = 'say hello to me, "quoted" and\nsplit'
            CHAT_BACKENDS.opencode.sendMessage({ chatId, cwd, sink, text })
            await waitFor(f => f.type === 'done')

            const journal = (await fetch(`${mock!.url}/__aimock/journal`).then(
                r => r.json(),
            )) as {
                body?: { messages?: { role?: string; content?: unknown }[] }
            }[]
            const userTexts = journal.flatMap(e =>
                (e.body?.messages ?? [])
                    .filter(m => m.role === 'user')
                    .map(m =>
                        typeof m.content === 'string'
                            ? m.content
                            : JSON.stringify(m.content),
                    ),
            )
            expect(userTexts.some(t => t.endsWith(text))).toBe(true)
            expect(userTexts.some(t => t.includes(`"${text}"`))).toBe(false)
            // Every server-mode turn carries how the chat renders replies (KaTeX math) as system text.
            expect(JSON.stringify(journal)).toContain(
                'renders your replies as markdown and typesets',
            )
        }, 60_000)

        test("sendMessage()'s reopen branch (reattachSessionSink) flushes a buffered turn to the NEW sink without an extra synthetic done", async () => {
            // Regression coverage for core/src/chatProviders/opencode.ts's sendMessage() "existing
            // session" branch, which must call sessionSink.ts's reattachSessionSink (flush, no synthetic
            // `done`) rather than rebindSessionSink (flush, THEN push a synthetic `done` whenever no turn
            // is active — which it always is right here, since turn 1 finishes before turn 2 is sent).
            // Swapping the two is a one-word change no prior test in this file catches.
            await setup()

            const cwd = await newTempDir()
            const chatId = 'opencode-mocked-reopen-' + Date.now()
            chatIds.push(chatId)
            anyChatOpened = true
            const {
                sink: sink1,
                frames: frames1,
                waitFor: waitFor1,
            } = makeChatFrameCollector()

            CHAT_BACKENDS.opencode.openSession({
                chatId,
                cwd,
                sink: sink1,
            })
            await waitFor1(f => f.type === 'models')
            CHAT_BACKENDS.opencode.setModel(chatId, 'mock/mock')

            // Queue turn 1, then detach IMMEDIATELY (synchronously, same tick) — sendMessage() here is
            // fire-and-forget (not async), and the mock's own --latency 40 (see setup()) guarantees the
            // reply can't land before this synchronous detach call runs.
            CHAT_BACKENDS.opencode.sendMessage({
                chatId,
                cwd,
                sink: sink1,
                text: 'hello',
            })
            expect(CHAT_BACKENDS.opencode.detachSink(chatId, sink1)).toBe(true)

            // Give the whole first turn (assistant-text, result, done) time to complete while detached.
            await new Promise(r => setTimeout(r, 3000))
            expect(frames1.some(f => f.type === 'assistant-text')).toBe(false)
            expect(frames1.some(f => f.type === 'done')).toBe(false)

            // Reopen with a FRESH sink — opencode.ts's sendMessage() "existing session" branch.
            const {
                sink: sink2,
                frames: frames2,
                waitFor: waitFor2,
            } = makeChatFrameCollector(60_000)
            CHAT_BACKENDS.opencode.sendMessage({
                chatId,
                cwd,
                sink: sink2,
                text: 'hello',
            })

            // Wait for the FULL picture to settle — 2 done frames total (turn 1's buffered done, then
            // turn 2's own done) — BEFORE checking anything about order. Checking order right after the
            // first assistant-text (before turn 1's own result/done have necessarily landed yet) is a race;
            // waiting for both dones first makes every ordering check below run against a stable array.
            await waitFor2(
                _f => frames2.filter(x => x.type === 'done').length >= 2,
                60_000,
            )

            // Turn 1's buffered tail must have arrived on sink2 (the flush) — assistant-text then done, in
            // order — as the FIRST content, ahead of turn 2's own.
            const firstAssistantIdx = frames2.findIndex(
                f => f.type === 'assistant-text',
            )
            expect(firstAssistantIdx).toBeGreaterThanOrEqual(0)
            const firstAssistant = frames2[firstAssistantIdx]
            if (firstAssistant.type === 'assistant-text')
                expect(firstAssistant.text).toBe('Hello!')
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
        }, 60_000)
    },
)
