// Test preload (registered in the repo-root bunfig.toml `[test].preload`).
// Redirects the layout disk cache to a throwaway temp dir so the test suite never writes to the real
// durable cache location (~/.bismuth/layout-cache). Must run before layout-cache.ts is imported — a
// preload does, which is why this lives here rather than in an individual test file (imports hoist).
import { afterAll, afterEach } from 'bun:test'
import { appendFileSync } from 'node:fs'
import { sweepTempDirs, registerTempDir, useRunTmpdir, sweepRunTmpdir } from './tempDirs'
import { spawnWithCurrentEnv } from '../src/processEnv'
import { useJsxStandIn } from './jsxRuntime'
import { usePlainStdio } from './stdioStreams'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// Every temp dir this run makes goes inside one folder of its own, removed by the sweep below
// (sweepRunTmpdir, which only this preload calls). A
// test's raw mkdtempSync, a spawned CLI's, a shell's `mktemp -d` and Chrome's profile all follow
// $TMPDIR (os.tmpdir() reads it on every call, and spawnWithCurrentEnv hands it to children), so
// none of them can leave a dir in the machine's $TMPDIR, also when the run is killed.
// Assigned first, so every dir below lands inside it. The name is short because a unix socket's
// path may hold only 104 characters. Guarded by core/test/testTmpdir.test.ts.
useRunTmpdir()

// Registered with the sweep as well: layout-cache.ts creates this dir lazily on first write, so it
// is not allocated through tempDir() and would otherwise be the one dir left behind every run.
const LAYOUT_CACHE_DIR = join(tmpdir(), `bismuth-layout-test-${randomUUID()}`)
process.env.BISMUTH_LAYOUT_CACHE_DIR ||= LAYOUT_CACHE_DIR
registerTempDir(LAYOUT_CACHE_DIR)

// The machine-wide home, unconditionally private to this run. `~/.bismuth` holds the daemon's vault
// registry (vaults.json), the run registry, gcal credentials, the chat model store and more, and
// a test that boots a core or calls a bismuthHome() consumer without its own override would write
// the throwaway vault it runs on straight into the user's real home (a realpath'd temp vault did, a
// few times an hour, until this). BISMUTH_HOME replaces `~/.bismuth` for core/src/bismuthHome.ts and
// its daemon copy; spawned children inherit it. Assigned even when the outer env already carries
// one: an inherited BISMUTH_HOME could itself be the real home. Every per-dir override (BISMUTH_RUN_DIR,
// BISMUTH_DAEMON_DIR, ...) still wins over it for its own dir. Guarded by
// core/test/testHomeGuard.test.ts.
const BISMUTH_HOME_DIR = join(tmpdir(), `bismuth-home-test-${randomUUID()}`)
process.env.BISMUTH_HOME = BISMUTH_HOME_DIR
registerTempDir(BISMUTH_HOME_DIR)

// No test starts the real speech model child (it would try to download 260 MB). core/src/voice/speech.ts
// speechAvailable() answers "unavailable" while this is set; tests of the engine pass their own fake worker.
process.env.BISMUTH_SPEECH_OFF = '1'

// Every folder a test makes is in a temp folder, where an agent's command makes a new file without a question. Tests of the
// question itself need it asked there; core/test/freePlace.test.ts takes this away again.
process.env.BISMUTH_ASK_IN_TEMP = '1'

// ...and the dirs above only reach a Bun.spawn child once the spawn default is fixed: Bun hands a
// child the environment the process STARTED with, so a runtime assignment never reaches a spawn
// without an explicit `env`, and every CLI, core or daemon a test spawned ran against the real
// `~/.bismuth`. spawnWithCurrentEnv makes the default the current `process.env`.
spawnWithCurrentEnv()

// Without this a finished file's stdio streams can make a later file's spawnSync spin forever on
// Bun before 1.4.3 (stdioStreams.ts). Guarded by core/test/stdioStreams.test.ts.
usePlainStdio()

// A test may import a module that reaches a `.tsx`, on a machine with no React (jsxRuntime.ts). Guarded by
// core/test/jsxRuntime.test.ts.
useJsxStandIn()

// The run registry, unconditionally private to this run. Every in-process core a test boots
// drops a record there (runRegistry.ts) naming its throwaway vault and this LIVE worker's pid, and
// the CLI gate folds every live record's vault into an HTTP-routed command's roots
// (visibilityCliGate.ts candidateRoots). Shared with ~/.bismuth/run, a parallel worker's sweep
// removed such a vault between the gate's existsSync and its realpath, and an unrelated agent
// `relay`/`gcal` call refused with "cannot resolve the vault root". Under --parallel each file is
// isolated, so this preload, its env and its sweep run once per file; plain `bun test` gets one.
const RUN_DIR = join(tmpdir(), `bismuth-run-test-${randomUUID()}`)
process.env.BISMUTH_RUN_DIR = RUN_DIR
registerTempDir(RUN_DIR)

// Under the gate's runner, each test that finishes is counted, so that the runner can tell a slow run from a
// stuck one (scripts/testHang.ts). A byte a test: a test may have a clock of its own, a file's size has none.
const beat = process.env.BISMUTH_TEST_BEAT
if (beat)
    afterEach(() => {
        try {
            appendFileSync(beat, '.')
        } catch {
            /* the run is over and its folder is gone */
        }
    })

// Sweep every tracked throwaway dir at the end of the RUN. This lives in the preload on purpose:
// hooks registered here apply to all test files, whereas a hook in helpers.ts would register only
// for the first file that imported it. See core/test/tempDirs.ts for the measurements behind this.
const sweepAll = () => {
    sweepTempDirs()
    sweepRunTmpdir()
}
afterAll(sweepAll)
process.on('exit', sweepAll)
