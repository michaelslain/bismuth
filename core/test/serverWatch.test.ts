// core/test/serverWatch.test.ts
//
// The server tests that wait on the vault watcher (an SSE frame, or a cache an outside edit
// invalidates). They run in the gate's one-at-a-time watcher phase; the rest of the server
// tests are in server.test.ts and run in parallel.
import { test, expect, spyOn } from 'bun:test'
import {
    writeFileSync,
    mkdirSync,
    renameSync,
    rmSync,
    utimesSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { writeNote } from '../src/files'
import { initializeSettings } from '../src/settings'
import { readRunRecords } from '../src/runRegistry'
import { makeSampleVault, tempDir } from './helpers'
import { openVaultEvents, WATCH_TEST_TIMEOUT_MS } from './support/vaultEvents'
import * as visibility from '../src/visibility'
import * as engine from '../src/engine'
import { configureParsedNotes, parsedNoteStats } from '../src/parsedNotes'
import { agentFetch, ownerFetch } from './support/ownerFetch'

// Isolate the daemon machine dir + the legacy claude-bot source for the WHOLE file. A
// daemon-enabled server (the merged-brain test) runs migrateDaemonState on boot AND again from
// the debounced settings-change handler that fires ~250ms after reconcile rewrites settings.yaml
// — the latter can outlive a per-test env restore. Set these at module scope (never restored)
// so neither path can ever touch the real ~/.claude-bot or write the real ~/.bismuth/daemon.
process.env.BISMUTH_DAEMON_DIR = tempDir('bismuth-srv-machine-')
process.env.BISMUTH_LEGACY_CLAUDE_BOT_DIR = join(
    tmpdir(),
    'bismuth-no-legacy-claude-bot-xyz',
)
// BISMUTH_DAEMON_BIN must ALSO be faked: daemonInstall.ts's daemonBinPath() falls back to the
// real installed ~/.bismuth/bin/bismuth-daemon when this is unset, and the "POST /daemon/setup"
// test below calls runSetup(), which spawns whatever daemonBinPath() resolves to. On a machine
// with the app installed, that's the REAL daemon binary's `--ensure-installed` — which rewrites
// the REAL, hardcoded ~/Library/LaunchAgents/com.bismuth.daemon.plist (daemonConfigPath() in
// daemon/src/lib/platform.ts is NOT derived from BISMUTH_DAEMON_DIR) with logsDir/workDir
// pointing at this test's throwaway tmp dir, and reloads (SIGTERMs + restarts) the live service.
// Pointing BISMUTH_DAEMON_BIN at a path that can't exist makes every daemonInstall.ts call a
// pure no-op (existsSync(bin) is false), so nothing is ever spawned.
process.env.BISMUTH_DAEMON_BIN = join(
    tmpdir(),
    'bismuth-no-real-daemon-binary-xyz',
)

// Bun's own per-test timeout is 5000ms by default, measured from test entry. until()'s clock
// starts later (after the caller's setup awaits), so a 5000ms until() deadline can never fire —
// Bun kills the test first and its generic message is all a reader ever sees. Every test(...)
// call that uses until() passes an explicit longer timeout (20000) for this reason; keep them in
// sync if this default changes.
const UNTIL_DEFAULT_TIMEOUT_MS = 15000

/** Renders the last polled value for a timeout message, without throwing on a Response (whose
 *  own fields are not enumerable, so JSON.stringify gives '{}') or dumping something enormous. */
function describeLast(v: unknown): string {
    if (v instanceof Response) return `Response ${v.status}`
    try {
        const s = JSON.stringify(v)
        if (s === undefined) return String(v)
        return s.length > 200 ? `${s.slice(0, 200)}…` : s
    } catch {
        return String(v)
    }
}

/** Poll `run` until `ok` accepts its result, or fail after `timeoutMs`. For a watcher-driven
 *  condition: the debounce is 250ms but the scheduler decides when it actually fires, so any
 *  fixed sleep is a race. Returns the accepted result so the caller can assert on it. */
async function until<T>(
    run: () => Promise<T>,
    ok: (v: T) => boolean,
    timeoutMs = UNTIL_DEFAULT_TIMEOUT_MS,
): Promise<T> {
    const deadline = Date.now() + timeoutMs
    let last: T = await run()
    while (!ok(last)) {
        if (Date.now() > deadline)
            throw new Error(
                `condition not met within ${timeoutMs}ms — last seen: ${describeLast(last)}`,
            )
        await new Promise(r => setTimeout(r, 25))
        last = await run()
    }
    return last
}

/** Resolves once the boot task-migration scan has reported (`ran` stays null until it does). */
async function migrationSettled(base: string): Promise<void> {
    await until(
        async () => (await (await ownerFetch(`${base}/tasks/migration`)).json()).ran,
        ran => ran !== null,
    )
}

test('writing a .daemon/pages/*.md page bumps dirty.tree (the DAEMON_PAGE_RE noise-classifier fix)', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Prime — gets SSE headers flushed (see the identical prime step in the /events tests above).
        await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'prime.md', contents: 'x' }),
        })

        const res = await ownerFetch(`${base}/events`)
        const reader = res.body!.getReader()
        const decoder = new TextDecoder()

        // Without the DAEMON_PAGE_RE fix, isDaemonRuntimeNoise would swallow this as .daemon/**
        // runtime churn — no tree dirty, no SSE-worthy signal (same failure mode crons/processes
        // definitions had before DAEMON_DEF_RE).
        // The app writes a page as the owner: an agent channel may not write into .daemon/.
        const token = readRunRecords().find(r => r.vault === vault)?.token
        await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-Bismuth-Token': token!,
            },
            body: JSON.stringify({
                path: '.daemon/pages/reply-drafts.md',
                contents: '---\ntype: daemon-page\ntitle: Hi\n---\n\nbody',
            }),
        })

        let buf = ''
        const start = Date.now()
        while (Date.now() - start < 2000) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value)
            const frames = buf.split('\n\n')
            buf = frames.pop() ?? ''
            for (const f of frames) {
                if (!f.startsWith('data: ')) continue
                const payload = JSON.parse(f.slice(6))
                if (
                    Array.isArray(payload.paths) &&
                    payload.paths.includes('.daemon/pages/reply-drafts.md')
                ) {
                    expect(payload.dirty.tree).toBe(true)
                    await reader.cancel()
                    return
                }
            }
        }
        throw new Error(`no SSE frame mentioned the page path; buf=${buf}`)
    } finally {
        server.stop(true)
    }
})

test('writing a note into a new .daemon/memory subfolder on disk bumps dirty.tree (issue #15)', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)

        // A real filesystem write outside the API — exactly what ClaudeCode adding a sub-folder
        // + file to its memory looks like (not the mutatingHandler path). It may land before the
        // watcher is live, so the catch-up has to report it too.
        const subPath = '.daemon/memory/topics/housing.md'
        mkdirSync(join(vault, '.daemon', 'memory', 'topics'), {
            recursive: true,
        })
        await Bun.write(join(vault, subPath), '# Housing notes\n')

        const frame = await events.waitForPath(subPath)
        expect(frame.dirty?.tree).toBe(true)
        await events.close()
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('daemon memory autosave git churn does not dirty the tree', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)

        // The memory dir's own autosave git repo — exactly what scheduleBackup's commit
        // touches on every memory write, not an API-driven change.
        mkdirSync(join(vault, '.daemon', 'memory', '.git', 'objects', 'ab'), {
            recursive: true,
        })
        await Bun.write(join(vault, '.daemon', 'memory', '.git', 'index'), 'x')
        await Bun.write(
            join(vault, '.daemon', 'memory', '.git', 'objects', 'ab', 'cd'),
            'y',
        )

        // A real memory note — this SHOULD dirty the tree. Whether its frame arrives alone or
        // batched with the git churn above (same debounce window), it's the frame under test:
        // its paths must not carry the .git churn along with it.
        const notePath = '.daemon/memory/topics/rent.md'
        mkdirSync(join(vault, '.daemon', 'memory', 'topics'), {
            recursive: true,
        })
        await Bun.write(join(vault, notePath), '# Rent notes\n')

        const frame = await events.waitForPath(notePath)
        // Any frame up to the note's carrying .git churn is itself the defect under test,
        // regardless of whether it's the one that also mentions notePath.
        const churn = events.frames
            .slice(0, events.after(frame))
            .flatMap(f => f.paths)
            .filter(p => p.includes('.daemon/memory/.git'))
        expect(churn).toEqual([])
        await events.close()
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('adding then removing a .png on disk marks dirty.tree in the SSE payload (classifyVault treats non-.md as structural)', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)
        const from = await events.quiesce()

        // A real filesystem write outside the API — this is exactly what a vault sync tool or a
        // manual drop into the vault folder looks like, and what Task 3's OS-drop upload also
        // triggers via the file watcher (not the mutatingHandler path).
        await Bun.write(join(vault, 'photo.png'), 'not-really-a-png')
        const added = await events.waitForPath('photo.png', from)
        expect(added.dirty?.tree).toBe(true)

        rmSync(join(vault, 'photo.png'))
        const removed = await events.waitForPath(
            'photo.png',
            events.after(added),
        )
        expect(removed.dirty?.tree).toBe(true)

        await events.close()
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('rewriting an existing .pdf and .pdf.draw names the path but dirties neither graph nor tree', async () => {
    const { vault, memory } = await makeSampleVault()
    await Bun.write(join(vault, 'paper.pdf'), 'pdf-v1')
    await Bun.write(join(vault, 'paper.pdf.draw'), 'draw-v1')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)
        // The watcher reports the fixture writes above when it goes live, before the presence
        // tracker may know them, and in a batch with whatever else it replays; a frame from that
        // batch is not the rewrite under test.
        const from = await events.quiesce()
        await Bun.write(join(vault, 'paper.pdf'), 'pdf-v2')
        const a = await events.waitForPath('paper.pdf', from)
        expect(a.dirty?.graph).toBe(false)
        expect(a.dirty?.tree).toBe(false)
        await Bun.write(join(vault, 'paper.pdf.draw'), 'draw-v2')
        const b = await events.waitForPath('paper.pdf.draw', events.after(a))
        expect(b.dirty?.graph).toBe(false)
        expect(b.dirty?.tree).toBe(false)
        await events.close()
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('GET /events frame includes the changed path on mutation', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Prime — gets headers flushed so the SSE response actually starts streaming.
        await ownerFetch(`${base}/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'prime-paths.md', kind: 'file' }),
        })
        const res = await ownerFetch(`${base}/events`)
        const reader = res.body!.getReader()
        const decoder = new TextDecoder()

        // Trigger another mutation we'll wait for.
        await ownerFetch(`${base}/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'tracked-path.md', kind: 'file' }),
        })

        let buf = ''
        const start = Date.now()
        while (Date.now() - start < 2000) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value)
            // Walk frames; only look at data frames (skip heartbeat comments).
            const frames = buf.split('\n\n')
            buf = frames.pop() ?? ''
            for (const f of frames) {
                if (!f.startsWith('data: ')) continue
                const payload = JSON.parse(f.slice(6))
                if (
                    Array.isArray(payload.paths) &&
                    payload.paths.includes('tracked-path.md')
                ) {
                    expect(typeof payload.version).toBe('number')
                    expect(payload.paths).toContain('tracked-path.md')
                    await reader.cancel()
                    return
                }
            }
        }
        throw new Error(`no SSE frame mentioned tracked-path.md; buf=${buf}`)
    } finally {
        server.stop(true)
    }
})

test('GET /events streams a version event after a mutating call', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Prime the version counter so the server sends an immediate snapshot when the
        // SSE stream connects. Without this, Bun won't flush response headers until the
        // first enqueue — causing `await ownerFetch('/events')` to hang.
        await ownerFetch(`${base}/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'prime.md', kind: 'file' }),
        })

        const res = await ownerFetch(`${base}/events`)
        expect(res.headers.get('content-type')).toContain('text/event-stream')
        const reader = res.body!.getReader()
        const decoder = new TextDecoder()

        // Read until we see a data frame with a version number (the initial snapshot).
        let buf = ''
        const start = Date.now()
        while (Date.now() - start < 2000) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value)
            const m = buf.match(/data: (\{.*?\})\n\n/)
            if (m) {
                const payload = JSON.parse(m[1])
                expect(typeof payload.version).toBe('number')
                expect(payload.version).toBeGreaterThan(0)
                await reader.cancel()
                return
            }
        }
        throw new Error(`no SSE event received; buffer: ${buf}`)
    } finally {
        server.stop(true)
    }
})

test('POST /rows notes source serves cached vault rows that a file edit invalidates', async () => {
    const vault = tempDir('bismuth-rows-cache-')
    const memory = tempDir('bismuth-rows-cache-mem-')
    await writeNote(vault, 'a.md', '---\ntags: [book]\n---\n')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const resolveNotes = async () =>
        (await (
            await ownerFetch(`${base}/rows`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    spec: { kind: 'notes', where: 'file.hasTag("book")' },
                }),
            })
        ).json()) as any[]
    try {
        // Populate the shared cache via /vault-data, then resolve a notes spec — it filters
        // the cached array rather than rescanning, and only "a" carries the tag.
        await ownerFetch(`${base}/vault-data`)
        expect((await resolveNotes()).map(r => r.file.name)).toEqual(['a'])
        // A new tagged note invalidates the cache; the next resolution rebuilds and sees it.
        // Poll rather than sleeping past the debounce — the condition waited for is the one
        // asserted right after.
        await writeNote(vault, 'b.md', '---\ntags: [book]\n---\n')
        const names = await until(
            () =>
                resolveNotes().then(rows => rows.map(r => r.file.name).sort()),
            ns => ns.length === 2,
        )
        expect(names).toEqual(['a', 'b'])
    } finally {
        server.stop(true)
    }
}, 20000) // until()'s own timeout (15000) must fire before Bun's per-test one does

test('POST /daily-note bumps version only on create (SSE carries the new path), not on the no-op reopen', async () => {
    const vault = tempDir('bismuth-daily-version-')
    await writeNote(
        vault,
        '.settings',
        [
            'dailyNotes:',
            '  - id: journal',
            '    label: Journal',
            '    folder: Journal',
            '    fileName: "{{date}} journal"',
        ].join('\n'),
    )
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const call = () =>
        ownerFetch(`${base}/daily-note`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: 'journal' }),
        })
    try {
        // Open the SSE stream so we can capture the frame emitted by the create, and let the
        // watcher report the boot writes (.settings above, and the config reload it triggers)
        // before taking the baseline.
        const events = await openVaultEvents(base, vault)
        const from = await events.quiesce()
        const v0 = (await (await ownerFetch(`${base}/version`)).json()).version

        // First call CREATES the note → it broadcasts an SSE frame naming the new path and
        // bumps the version. We don't assert an exact delta: writing the note also triggers
        // the vault file-watcher, which may invalidate again — B3's guarantee is about the
        // NO-OP reopen below, not the precise create delta.
        const r1 = await (await call()).json()
        expect(r1.created).toBe(true)
        await events.waitForPath(r1.path, from)

        // Once the marker's frame lands, the create's own watcher echo has been published, so
        // its version is the stable baseline.
        const settledAt = await events.quiesce()
        const settled = events.frames[settledAt - 1]!.version
        expect(settled).toBeGreaterThan(v0) // the create bumped the version

        // Second call is a no-op (note already exists) → it writes nothing, so it must NOT
        // invalidate / bump the version (the core of bugfix B3). A late bump would be published
        // before the next marker's frame, so the marker is the only change between the two.
        const r2 = await (await call()).json()
        expect(r2.created).toBe(false)
        const doneAt = await events.quiesce()
        expect(events.frames.slice(settledAt, doneAt).map(f => f.version)).toEqual([
            settled + 1,
        ])
        await events.close()
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('the per-request deny list is cached per vault version, and invalidated by an edit', async () => {
    // A raw timing assertion (warm < cold) is what the audit's benchmark shape suggests, but wall-clock
    // deltas flake under CI/sandbox scheduling jitter. A call counter around buildDenyPaths gives the
    // same signal deterministically: the walk (visibility.ts's exported entry point) must run exactly
    // once while the vault is unchanged, no matter how many non-owner requests ask in between, and must
    // run AGAIN after an edit — that second half is the one that actually matters (a stale cache serving
    // permissive data past an edit is the bug class to avoid).
    const { vault, memory } = await makeSampleVault()
    await Bun.write(
        join(vault, 'Private', 'secret.md'),
        '---\nvisibility: hidden\n---\nSENTINEL-CACHE\n',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    // The watcher may still report the vault's own setup writes; let it, so no late one drops the memo
    // between the two reads.
    const events = await openVaultEvents(base, vault, memory)
    await events.quiesce()
    const walkSpy = spyOn(visibility, 'buildDenyPaths')
    try {
        // Two tokenless reads of a VISIBLE note: the second must hit the memo, not re-walk the vault.
        const first = await agentFetch(`${base}/file?path=essay.md`)
        expect(first.status).toBe(200)
        const second = await agentFetch(`${base}/file?path=essay.md`)
        expect(second.status).toBe(200)
        expect(walkSpy).toHaveBeenCalledTimes(1)

        // An edit must still take effect: unhide the note, then a tokenless read succeeds — proving the
        // memo was dropped (invalidated), not left stale, and that a fresh walk ran to pick up the edit.
        await Bun.write(
            join(vault, 'Private', 'secret.md'),
            'no frontmatter now\n',
        )
        // Poll rather than sleeping past the 250ms watcher debounce. A fixed 400ms wait is a
        // race with the scheduler, not a guarantee, and it flaked repeatedly. The condition
        // being waited for is the one the test then asserts, so a timeout here fails with the
        // same signal a bad sleep would have — just deterministically.
        const after = await until(
            () => agentFetch(`${base}/file?path=Private/secret.md`),
            r => r.status === 200,
        )
        expect(after.status).toBe(200)
        // At least one fresh walk, not exactly one: the server drops the list when it starts taking an
        // edit in and again when its feeds have followed, so a poll landing between the two walks as
        // well, is still refused, and must not leave its list behind.
        expect(walkSpy.mock.calls.length).toBeGreaterThan(1)

        // Once the edit is published nothing drops the list, so of two more reads only the first may walk.
        await events.quiesce()
        const third = await agentFetch(`${base}/file?path=Private/secret.md`)
        expect(third.status).toBe(200)
        const walked = walkSpy.mock.calls.length
        const fourth = await agentFetch(`${base}/file?path=Private/secret.md`)
        expect(fourth.status).toBe(200)
        expect(walkSpy).toHaveBeenCalledTimes(walked)
        await events.close()
    } finally {
        walkSpy.mockRestore()
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('POST /move produces exactly ONE structural invalidation, not two', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // The watcher replays the fixture's own write of essay.md when it goes live; that is
        // not a wave of the move.
        const events = await openVaultEvents(base, vault, memory)
        const from = await events.quiesce()
        await ownerFetch(`${base}/move`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: 'essay.md', to: 'essay2.md' }),
        })
        // An unsuppressed echo of the move is published by the time the marker's frame is.
        const to = await events.quiesce()
        await events.close()
        const waves = events.frames
            .slice(from, to)
            .filter(f => f.paths.includes('essay.md'))
        expect(waves.length).toBe(1)
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('an EXTERNAL write inside the suppression window is still reported', async () => {
    // Guards the fix from over-suppressing: write via the API, then write the SAME path from
    // outside the server (node:fs), and assert the watcher still publishes it as its OWN,
    // separate wave. Without this, a too-broad suppression silently drops CLI/agent/git edits.
    //
    // The API write's echo is flushed BEFORE the external write. Without that gap, pre-fix,
    // the API write's own (unsuppressed) watcher echo and the external write both land inside
    // the SAME pending debounce batch and get coalesced by the existing pendingVault Set into
    // one flush — so a naive assertion of "at least 2 waves" passes whether or not suppression
    // exists at all (verified: it does, both before and after this fix). Flushing first forces
    // the self-echo out on its own if it isn't suppressed, which is what makes the counts
    // diverge: pre-fix that flush is a REAL, extra wave (3 total); post-fix it never happens
    // (2 total).
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)
        const from = await events.quiesce()

        // The API write — its OWN watcher echo is exactly what the suppression is meant to
        // swallow, and it does: this is reported once, inline, by mutatingHandler itself.
        await ownerFetch(`${base}/set-property`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'essay.md',
                key: 'reviewed',
                value: true,
            }),
        })

        // Flush the API write's own echo BEFORE the external write — see the comment above for
        // why this is what makes the assertion able to fail. An echo the suppression let through
        // is published by the time the marker's frame is.
        await events.quiesce()

        // An external actor — the CLI, an agent, a `git checkout`, the daemon — touches the SAME
        // path well after the API's own echo has already been consumed (see consumeSelfWritten),
        // so this write's echo must not be mistaken for it.
        writeFileSync(
            join(vault, 'essay.md'),
            '# Essay\n\nReligion and historical materialism.\n\nExternal edit.\n',
        )

        const to = await events.quiesce()
        await events.close()
        const waves = events.frames
            .slice(from, to)
            .filter(f => f.paths.includes('essay.md'))

        // Exactly 2: one wave for the API's own write (published inline) and one for the
        // external write the watcher must still catch. A 3rd (the API write's own un-suppressed
        // echo, flushed by the watcher on its own timer) is the pre-fix failure mode.
        expect(waves.length).toBe(2)
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('a rejected property write (404 on a stale path) does not leave its path falsely armed', async () => {
    // A write to a path with no note must take its self-write mark back off.
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)
        const from = await events.quiesce()

        // ghost.md never existed — set-property answers 404 and writes nothing.
        const setRes = await ownerFetch(`${base}/set-property`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'ghost.md',
                key: 'reviewed',
                value: true,
            }),
        })
        expect(setRes.status).toBe(404)

        // An external write to that same (never-touched) path, right after the rejection.
        writeFileSync(join(vault, 'ghost.md'), '# Ghost\n\nExternal write.\n')

        const to = await events.quiesce()
        await events.close()
        const waves = events.frames
            .slice(from, to)
            .filter(f => f.paths.includes('ghost.md'))

        // The rejected request publishes nothing, so the only wave is the external write's own. It is
        // 0 when ghost.md stays falsely armed and the watcher swallows the external write.
        expect(waves.length).toBe(1)
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('a rejected mutation (destination already exists) does not leave its paths falsely armed', async () => {
    // Guards unmarkSelfWritten: markSelfWritten runs BEFORE run(), on intent to write, not
    // confirmed success. If run() rejects (validation failure, nothing written), the mark must
    // come back off — otherwise the path stays "self-written" for the rest of the window with
    // nothing on disk to have echoed, and a genuine external write to it right afterward is
    // wrongly swallowed. Worse: since invalidate() is never reached on a throw, there's no
    // version bump either, so the /version poll can't self-heal it — the graph/tree just stay
    // stale for that path until it happens to be written again.
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)
        const from = await events.quiesce()

        // housing.md already exists (makeSampleVault) — renaming essay.md onto it must 409 and
        // must not touch either file: moveEntry checks the destination BEFORE it renames.
        const moveRes = await ownerFetch(`${base}/move`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: 'essay.md', to: 'housing.md' }),
        })
        expect(moveRes.status).toBe(409)

        // An external write to the (untouched) source path, right after the rejected move.
        writeFileSync(
            join(vault, 'essay.md'),
            '# Essay\n\nReligion and historical materialism.\n\nExternal edit after a rejected move.\n',
        )

        const to = await events.quiesce()
        await events.close()
        const waves = events.frames
            .slice(from, to)
            .filter(f => f.paths.includes('essay.md'))

        // The failed move published nothing (invalidate() was never reached), so the only wave
        // is the external write's own. Pre-fix this is 0: essay.md stayed falsely armed from the
        // rejected move's mark, and the external write's echo was silently swallowed.
        expect(waves.length).toBe(1)
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('an external delete or folder rename of cached notes leaves no stale parse entry', async () => {
    configureParsedNotes({ now: () => Date.now() + 10_000 })
    const { vault, memory } = await makeSampleVault()
    mkdirSync(join(vault, 'pile'), { recursive: true })
    writeFileSync(join(vault, 'pile', 'one.md'), '# One\n')
    writeFileSync(join(vault, 'pile', 'two.md'), '# Two\n')
    await initializeSettings(vault)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await migrationSettled(base)
        // Let the watcher report the boot writes, then disconnect: with a client connected every
        // structural flush rebuilds the graph for the view warm-up, which would re-parse the
        // renamed notes under their new paths.
        const events = await openVaultEvents(base, vault, memory)
        await events.quiesce()
        await events.close()
        await ownerFetch(`${base}/graph`) // also waits out a warm-up build still in flight
        await ownerFetch(`${base}/vault-data`)
        // With no client connected nothing re-parses, so the count only falls as the watcher's
        // flushes drop entries; a stale entry keeps it above the target until the deadline.
        const entries = async () => parsedNoteStats().entries
        const start = parsedNoteStats().entries

        rmSync(join(vault, 'essay.md'))
        const afterDelete = await until(entries, n => n <= start - 1)
        expect(afterDelete).toBe(start - 1)

        renameSync(join(vault, 'pile'), join(vault, 'heap'))
        await until(entries, n => n <= afterDelete - 2)
        expect(parsedNoteStats().entries).toBe(afterDelete - 2)
    } finally {
        server.stop(true)
        configureParsedNotes()
    }
}, WATCH_TEST_TIMEOUT_MS)

test('a note mv-d into the vault during boot (old birthtime, fresh ctime) is not seeded, so its first change is structural', async () => {
    const { vault, memory } = await makeSampleVault()
    await initializeSettings(vault)
    const outside = tempDir('mv-in-')
    const src = join(outside, 'moved.md')
    writeFileSync(src, '# Moved\n')
    const old = new Date('2020-01-01T00:00:00Z')
    utimesSync(src, old, old) // pulls birthtime back on macOS; a rename keeps it
    // hold the boot scan so the rename always lands before it, and the scan always runs before the
    // watcher's debounced flush
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    const server = createServer({
        vault,
        memory,
        port: 0,
        beforeTaskMigration: () => held,
    })
    const base = `http://localhost:${server.port}`
    try {
        // The rename waits for the watcher to go live (the scan is still held, so it is still
        // boot for the tracker). A note renamed in before then keeps its old mtime, so the
        // catch-up can only report it as an unknown-extent change that names no path.
        const events = await openVaultEvents(base, vault, memory)
        const from = await events.quiesce()
        renameSync(src, join(vault, 'moved.md')) // during boot: old birthtime, fresh ctime
        release()
        await migrationSettled(base)
        const first = await events.waitForPath('moved.md', from)
        await events.close()
        expect(first.dirty?.tree).toBe(true)
    } finally {
        release()
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)

test('with an SSE client connected, a structural edit rebuilds the graph once, plus once when its settle lands', async () => {
    const { vault, memory } = await makeSampleVault()
    await initializeSettings(vault)
    const build = spyOn(engine, 'buildGraph')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const events = await openVaultEvents(base, vault, memory)
    try {
        // A boot write the watcher reports late is a structural flush of its own, and with a
        // client connected it rebuilds the graph; let those land before the baseline.
        await events.quiesce()
        await ownerFetch(`${base}/graph`)
        // The client's arrival lets the parked warm-up run; wait for its pass on the current graph.
        await migrationSettled(base)
        await new Promise(r => setTimeout(r, 100))
        const baseline = build.mock.calls.length
        await ownerFetch(`${base}/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'Warm.md', kind: 'file' }),
        })
        // The new note is served at once with a rough layout; the rebuild after its pinned settle is
        // the second build. The view warm-up adds none.
        await until(
            async () => build.mock.calls.length,
            n => n === baseline + 2,
        )
        await new Promise(r => setTimeout(r, 100))
        expect(build.mock.calls.length).toBe(baseline + 2)
    } finally {
        await events.close()
        build.mockRestore()
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)
