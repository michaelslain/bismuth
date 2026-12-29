// enableProcess/disableProcess's "is it already in the target state?" checks must agree with
// parseProcessFrontmatter's own default, which treats a definition with NO `enabled:` key as
// ENABLED (`frontmatter.enabled !== "false"`). enableProcess used to ask `=== "true"`, so a file
// that omitted the key looked disabled to it and a no-op enable rewrote the file on disk —
// contradicting the function's documented "Idempotent: succeeds even if already enabled".
// These tests pin the agreement, in both directions, by asserting on the file's mtime+bytes.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import {
    mkdtempSync,
    rmSync,
    writeFileSync,
    readFileSync,
    statSync,
    mkdirSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import {
    enableProcess,
    disableProcess,
    startProcesses,
    listProcesses,
    reapOrphans,
    stopProcessesForVault,
    startProcess,
    loadProcessDefs,
} from '../src/daemon/process.ts'
import { processStart } from '../../core/src/processStart.ts'
import { parseFrontmatter } from '../src/lib/frontmatter.ts'
import { isStarted, noteStarted } from '../src/lib/startedProcesses.ts'
import type { VaultContext } from '../src/lib/config.ts'

/** The processes folder of a new vault, which is where the daemon keeps them. */
function processesOf(prefix: string): string {
    const dir = join(mkdtempSync(join(tmpdir(), prefix)), '.daemon', 'processes')
    mkdirSync(dir, { recursive: true })
    return dir
}
const rootOf = (dir: string) => dirname(dirname(dir))

let processesDir: string
let ctx: VaultContext

beforeEach(() => {
    processesDir = processesOf('bismuth-process-fixture-')
    ctx = { processesDir, root: rootOf(processesDir) } as unknown as VaultContext
})

afterEach(() => {
    rmSync(rootOf(processesDir), { recursive: true, force: true })
})

function procFile(name: string, fm: string, body = 'a process'): string {
    const p = join(processesDir, `${name}.md`)
    writeFileSync(p, `---\n${fm}\n---\n\n${body}\n`)
    return p
}

test('enabling a process whose file OMITS `enabled:` does not rewrite the file (it is already enabled)', async () => {
    // No `enabled:` key at all — parseProcessFrontmatter reads this as enabled:true.
    const p = procFile('implicit', 'command: sleep')
    const before = readFileSync(p, 'utf-8')

    const res = await enableProcess('implicit', ctx)
    expect(res.ok).toBe(true)

    // The file is untouched — byte-for-byte. Before the fix this gained an `enabled: "true"` line.
    expect(readFileSync(p, 'utf-8')).toBe(before)
    expect(before).not.toContain('enabled')
})

test('enabling a process that is explicitly disabled DOES flip it on disk', async () => {
    const p = procFile('off', 'command: sleep\nenabled: false')

    const res = await enableProcess('off', ctx)
    expect(res.ok).toBe(true)

    const after = readFileSync(p, 'utf-8')
    expect(after).toContain('enabled: true')
    expect(after).not.toContain('enabled: false')
})

test('disabling a process whose file OMITS `enabled:` DOES write it (it was implicitly enabled)', async () => {
    // The mirror case: disableProcess's `=== "false"` check is already correct, so an implicitly
    // enabled process must still be flipped off. This guards the fix from being over-applied.
    const p = procFile('implicit-off', 'command: sleep')

    const res = await disableProcess('implicit-off', ctx)
    expect(res.ok).toBe(true)
    expect(readFileSync(p, 'utf-8')).toContain('enabled: false')
})

test('enableProcess is idempotent: a second call still leaves the file untouched', async () => {
    const p = procFile('twice', 'command: sleep\nenabled: true')
    await enableProcess('twice', ctx)
    const afterFirst = readFileSync(p, 'utf-8')
    const mtimeFirst = statSync(p).mtimeMs

    await enableProcess('twice', ctx)
    expect(readFileSync(p, 'utf-8')).toBe(afterFirst)
    expect(statSync(p).mtimeMs).toBe(mtimeFirst)
})

// #followup-1: writeProcessFile's pass-through loop writes every frontmatter value bare
// (`${key}: ${value}`). Before this task, parseFrontmatter never unquoted anything, so a
// quoted `name` re-read back into `frontmatter.name` still HELD its own quotes — passing
// them straight through the identity write was safe by construction. Now that
// parseFrontmatter unquotes on read, a naive pass-through would write the plain value back
// bare and corrupt any name that actually needs quoting (a colon, in this case) on the very
// next enable/disable flip. This pins the fix: `name` alone is re-escaped via
// frontmatterValue before writeProcessFile writes it.
test('enableProcess re-quotes a display name that needs it (contains a colon) rather than corrupting it on the next write', async () => {
    const p = procFile(
        'ops-nightly',
        'command: sleep\nname: "Ops: Nightly"\nenabled: false',
    )
    const res = await enableProcess('ops-nightly', ctx)
    expect(res.ok).toBe(true)

    const after = readFileSync(p, 'utf-8')
    expect(after).toContain('enabled: true')
    const { frontmatter } = parseFrontmatter(after)
    expect(frontmatter.name).toBe('Ops: Nightly')
})

test('enableProcess reports a missing definition instead of throwing', async () => {
    const res = await enableProcess('nope', ctx)
    expect(res.ok).toBe(false)
    expect(res.error).toContain('nope')
})

test('a process whose command does not exist is reported failed instead of crashing the daemon', async () => {
    // Before the fix this test does not fail — it takes the whole `bun test` process down with an
    // unhandled 'error' event, which is precisely the daemon-wide crash being fixed.
    mkdirSync(join(processesDir, 'logs'), { recursive: true })
    const ctx2 = {
        processesDir,
        root: rootOf(processesDir),
        logsDir: join(processesDir, 'logs'),
    } as unknown as VaultContext
    procFile('ghost', 'command: /nonexistent/bin/ghost-daemon\nrestart: always\nenabled: true')

    await startProcesses(ctx2)
    await new Promise(r => setTimeout(r, 400)) // the spawn error arrives on a later tick

    const { processes } = await listProcesses(ctx2)
    const ghost = processes.find(p => p.name === 'ghost')
    expect(ghost?.running).toBe(false)
    expect(ghost?.status).toBe('failed')
    expect(ghost?.error).toContain('ENOENT')
    expect(ghost?.restarts).toBe(0) // a missing binary does not fix itself: no restart loop

    await stopProcessesForVault(ctx2)
})

// #followup-1: `procKey`/pid files/log files must be keyed by the def's FILE slug
// (`web-search`, from `web-search.md`), never its display name (`name: "Web Search"`
// in frontmatter) — the two can differ, and every external caller (HTTP/CLI/MCP)
// already addresses a process by its file basename. This pins the whole chain: a
// running child started under a display-named def writes its pid/log files under
// the slug, and disableProcess (looked up by slug) actually stops the live child.
test('disableProcess stops a running child keyed by the FILE slug, never the display name — pid/log paths use the slug too', async () => {
    const logsDir = join(processesDir, 'logs')
    mkdirSync(logsDir, { recursive: true })
    const ctx2 = {
        processesDir,
        root: rootOf(processesDir),
        logsDir,
    } as unknown as VaultContext

    // The duration carries this test process's pid: spawnProcess reaps any machine-wide `ps` row
    // whose argv matches the def as an orphan, so a fixed `sleep 100` gets SIGTERMed by a second
    // `bun test` running at the same time (another worktree's suite) and this child reads as dead.
    const secs = `100.${process.pid}`
    procFile(
        'web-search',
        `command: sleep\nargs: ["${secs}"]\nname: "Web Search"\nrestart: never\nenabled: true`,
    )

    await startProcesses(ctx2)
    await new Promise(r => setTimeout(r, 200)) // let the spawn land

    const before = (await listProcesses(ctx2)).processes.find(
        p => p.name === 'Web Search',
    )
    expect(before?.running).toBe(true)
    const pid = before!.pid!

    // pid + log files are named by the file slug, never the display name.
    expect(
        readFileSync(join(processesDir, '.pids', 'web-search.pid'), 'utf-8')
            .split('\n')[0],
    ).toBe(String(pid))
    expect(() =>
        statSync(join(processesDir, '.pids', 'Web Search.pid')),
    ).toThrow()
    expect(() =>
        statSync(join(logsDir, 'web-search.stdout.log')),
    ).not.toThrow()

    const res = await disableProcess('web-search', ctx2)
    expect(res.ok).toBe(true)

    await new Promise(r => setTimeout(r, 300)) // SIGTERM + exit handler settle

    const after = (await listProcesses(ctx2)).processes.find(
        p => p.name === 'Web Search',
    )
    expect(after?.running).toBe(false)

    const raw = readFileSync(join(processesDir, 'web-search.md'), 'utf-8')
    expect(raw).toContain('enabled: false')
    const { frontmatter } = parseFrontmatter(raw)
    expect(frontmatter.name).toBe('Web Search')

    await stopProcessesForVault(ctx2)
})

// A copied vault carries its source vault's `.pids/<file>.pid`. When the copy starts, that pid is
// the source vault's live, supervised child: the stale-pid path must leave it alone (and still
// clear the copy's pid file), instead of SIGTERMing the other vault's process.
test("a vault whose pid file names another vault's supervised child does not kill that child", async () => {
    const vaultB = processesOf('bismuth-process-fixture-b-')
    const mkCtx = (dir: string) => {
        const logsDir = join(dir, 'logs')
        mkdirSync(logsDir, { recursive: true })
        return { processesDir: dir, root: rootOf(dir), logsDir } as unknown as VaultContext
    }
    const ctxA = mkCtx(processesDir)
    const ctxB = mkCtx(vaultB)
    // Per-test-process duration: see the slug test above for why a fixed `sleep 100` is unsafe.
    const def = `command: sleep\nargs: ["101.${process.pid}"]\nrestart: never\nenabled: true`
    const body = '---\n' + def + '\n---\n\na process\n'
    writeFileSync(join(processesDir, 'elo-score.md'), body)
    writeFileSync(join(vaultB, 'elo-score.md'), body)
    try {
        await startProcesses(ctxA)
        await new Promise(r => setTimeout(r, 200))
        const pidA = (await listProcesses(ctxA)).processes.find(
            p => p.name === 'elo-score',
        )?.pid
        expect(pidA).toBeGreaterThan(0)

        // Clone A's pid file into B, as copying the vault does.
        mkdirSync(join(vaultB, '.pids'), { recursive: true })
        writeFileSync(
            join(vaultB, '.pids', 'elo-score.pid'),
            readFileSync(join(processesDir, '.pids', 'elo-score.pid'), 'utf-8'),
        )

        await startProcesses(ctxB)
        await new Promise(r => setTimeout(r, 300))

        // A's child is alive and is still A's managed pid.
        expect(() => process.kill(pidA!, 0)).not.toThrow()
        const afterA = (await listProcesses(ctxA)).processes.find(
            p => p.name === 'elo-score',
        )
        expect(afterA?.running).toBe(true)
        expect(afterA?.pid).toBe(pidA)
        // B runs its own child and its pid file names it, not A's.
        const pidB = (await listProcesses(ctxB)).processes.find(
            p => p.name === 'elo-score',
        )?.pid
        expect(pidB).toBeGreaterThan(0)
        expect(pidB).not.toBe(pidA)
        expect(
            readFileSync(join(vaultB, '.pids', 'elo-score.pid'), 'utf-8')
                .split('\n')[0],
        ).toBe(String(pidB))
    } finally {
        await stopProcessesForVault(ctxB)
        await stopProcessesForVault(ctxA)
        rmSync(rootOf(vaultB), { recursive: true, force: true })
    }
})

// The boot-time reap reads the same copied pid file: it clears the file but leaves the other
// vault's supervised child running.
test("reapOrphans leaves another vault's supervised child alive and clears the copied pid file", async () => {
    const vaultB = processesOf('bismuth-process-fixture-b-')
    const logsDir = join(processesDir, 'logs')
    mkdirSync(logsDir, { recursive: true })
    const ctxA = { processesDir, root: rootOf(processesDir), logsDir } as unknown as VaultContext
    const ctxB = { processesDir: vaultB, root: rootOf(vaultB), logsDir: vaultB } as unknown as VaultContext
    const body = `---\ncommand: sleep\nargs: ["102.${process.pid}"]\nrestart: never\nenabled: true\n---\n\na process\n`
    writeFileSync(join(processesDir, 'elo-score.md'), body)
    writeFileSync(join(vaultB, 'elo-score.md'), body)
    try {
        await startProcesses(ctxA)
        await new Promise(r => setTimeout(r, 200))
        const pidA = (await listProcesses(ctxA)).processes.find(
            p => p.name === 'elo-score',
        )?.pid
        expect(pidA).toBeGreaterThan(0)
        mkdirSync(join(vaultB, '.pids'), { recursive: true })
        writeFileSync(join(vaultB, '.pids', 'elo-score.pid'), String(pidA))

        await reapOrphans(ctxB)

        expect(() => process.kill(pidA!, 0)).not.toThrow()
        expect(() =>
            statSync(join(vaultB, '.pids', 'elo-score.pid')),
        ).toThrow()
    } finally {
        await stopProcessesForVault(ctxA)
        rmSync(rootOf(vaultB), { recursive: true, force: true })
    }
})

// ── What the reaper may kill ─────────────────────────────────────────────────
// Every duration carries this test process's pid, so no other program's `sleep` can match.

/** The daemon does not run on Windows: nothing there says when a process started, and `sh` is not its shell. */
const daemonTest = test.skipIf(process.platform === 'win32')

const alive = (p: ChildProcess) => p.exitCode === null && p.signalCode === null

function logCtx(): VaultContext {
    mkdirSync(join(processesDir, 'logs'), { recursive: true })
    return {
        processesDir,
        root: rootOf(processesDir),
        logsDir: join(processesDir, 'logs'),
    } as unknown as VaultContext
}

/** A pid file as the daemon itself writes it. */
function recordOf(name: string, record: string): void {
    mkdirSync(join(processesDir, '.pids'), { recursive: true })
    writeFileSync(join(processesDir, '.pids', `${name}.pid`), record)
    noteStarted(rootOf(processesDir), name, record)
}

async function withSleeper(
    secs: string,
    run: (sleeper: ChildProcess) => Promise<void>,
): Promise<void> {
    const sleeper = spawn('sleep', [secs], { stdio: 'ignore', detached: true })
    try {
        await new Promise(r => sleeper.once('spawn', r))
        await run(sleeper)
    } finally {
        sleeper.kill('SIGKILL')
    }
}

test("a program that only looks like a definition is never killed, at boot or before a start", async () => {
    const secs = `103.${process.pid}`
    const ctx2 = logCtx()
    procFile('mine', `command: sleep\nargs: ["${secs}"]\nrestart: never`)
    await withSleeper(secs, async users => {
        await reapOrphans(ctx2)
        await startProcesses(ctx2)
        await new Promise(r => setTimeout(r, 300))
        expect(alive(users)).toBe(true)
        await stopProcessesForVault(ctx2)
    })
})

test('a pid file whose pid now belongs to another process kills nothing', async () => {
    const secs = `104.${process.pid}`
    const ctx2 = logCtx()
    procFile('reused', `command: sleep\nargs: ["1.${process.pid}"]\nrestart: never`)
    const pidFile = join(processesDir, '.pids', 'reused.pid')
    await withSleeper(secs, async users => {
        for (const record of [`${users.pid}`, `${users.pid}\nThu Jan  1 00:00:00 1970`]) {
            recordOf('reused', record)
            await reapOrphans(ctx2)
            await new Promise(r => setTimeout(r, 100))
            expect(alive(users)).toBe(true)
            expect(() => statSync(pidFile)).toThrow()
        }
    })
})

daemonTest('an orphan the daemon recorded is reaped', async () => {
    const secs = `105.${process.pid}`
    const ctx2 = logCtx()
    procFile('orphan', `command: sleep\nargs: ["${secs}"]\nrestart: never`)
    await withSleeper(secs, async orphan => {
        recordOf('orphan', `${orphan.pid}\n${await processStart(orphan.pid!)}`)
        await reapOrphans(ctx2)
        await new Promise(r => setTimeout(r, 100))
        expect(alive(orphan)).toBe(false)
    })
})

daemonTest('a pid file that the daemon did not write stops nothing, also with the right start time and command', async () => {
    const secs = `109.${process.pid}`
    const ctx2 = logCtx()
    procFile('planted', `command: sleep\nargs: ["${secs}"]\nrestart: never`)
    mkdirSync(join(processesDir, '.pids'), { recursive: true })
    const pidFile = join(processesDir, '.pids', 'planted.pid')
    await withSleeper(secs, async users => {
        const start = await processStart(users.pid!)
        for (const record of [`${users.pid}\n${start}`, String(users.pid)]) {
            // the daemon started another one by that name
            noteStarted(rootOf(processesDir), 'planted', `1\n${start}`)
            writeFileSync(pidFile, record)
            await reapOrphans(ctx2)
            await new Promise(r => setTimeout(r, 100))
            expect(alive(users)).toBe(true)
            expect(() => statSync(pidFile)).toThrow()
        }
    })
})

daemonTest('a pid file with no start time reaps the process running exactly its command, before a start', async () => {
    const secs = `107.${process.pid}`
    const ctx2 = logCtx()
    procFile('dated', `command: sleep\nargs: ["${secs}"]\nrestart: never`)
    await withSleeper(secs, async orphan => {
        recordOf('dated', String(orphan.pid))
        try {
            await startProcesses(ctx2)
            await new Promise(r => setTimeout(r, 300))
            expect(alive(orphan)).toBe(false)
        } finally {
            await stopProcessesForVault(ctx2)
        }
    })
})

test('a pid file with no start time leaves a longer command alone and starts its own', async () => {
    const secs = `108.${process.pid}`
    const ctx2 = logCtx()
    procFile('other', `command: sleep\nargs: ["${secs}"]\nrestart: never`)
    await withSleeper(`${secs}1`, async users => {
        recordOf('other', String(users.pid))
        try {
            await startProcesses(ctx2)
            await new Promise(r => setTimeout(r, 300))
            expect(alive(users)).toBe(true)
            const [own] = (await listProcesses(ctx2)).processes
            expect(own!.running).toBe(true)
            expect(own!.pid).not.toBe(users.pid)
        } finally {
            await stopProcessesForVault(ctx2)
        }
    })
})

daemonTest('a started child is recorded with its start time', async () => {
    const ctx2 = logCtx()
    procFile('rec', `command: sleep\nargs: ["106.${process.pid}"]\nrestart: never`)
    await startProcesses(ctx2)
    await new Promise(r => setTimeout(r, 300))
    const [pid, start] = readFileSync(
        join(processesDir, '.pids', 'rec.pid'),
        'utf-8',
    ).split('\n')
    expect(start).toBe((await processStart(Number(pid)))!)
    expect(isStarted(rootOf(processesDir), 'rec', `${pid}\n${start}`)).toBe(true)
    await stopProcessesForVault(ctx2)
})

daemonTest('starting a process that waits to restart leaves exactly one child', async () => {
    const ctx2 = logCtx()
    const spawns = join(processesDir, 'spawns')
    const script = join(processesDir, 'flaky.sh')
    // Crashes the first time, then stays up.
    writeFileSync(
        script,
        `echo $$ >> "${spawns}"\nif [ $(wc -l < "${spawns}") -eq 1 ]; then exit 1; fi\nexec sleep 30\n`,
    )
    procFile('flaky', `command: sh\nargs: ["${script}"]\nrestartDelay: 400`)
    const pids = () => readFileSync(spawns, 'utf-8').trim().split('\n').map(Number)
    try {
        await startProcesses(ctx2)
        await new Promise(r => setTimeout(r, 300)) // crashed, restart due in 800ms
        expect(startProcess('flaky', ctx2).ok).toBe(true)
        await new Promise(r => setTimeout(r, 1200)) // past the cancelled restart
        expect(pids().length).toBe(2)
    } finally {
        await stopProcessesForVault(ctx2)
        // Only this script's own children.
        for (const pid of pids().slice(1)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch {}
        }
    }
})

test('a restartDelay that is zero or not a number falls back to the default', async () => {
    for (const [name, value] of [['a', 'soon'], ['b', '0'], ['c', ''], ['d', '-5'], ['e', '250']])
        procFile(name!, `command: sleep\nrestartDelay: ${value}`)
    const delays = Object.fromEntries(
        (await loadProcessDefs(ctx)).map(d => [d.file, d.restartDelay]),
    )
    expect(delays).toEqual({ a: 1000, b: 1000, c: 1000, d: 1000, e: 250 })
})
