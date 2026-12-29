import { test, expect, spyOn } from 'bun:test'
import {
    writeFileSync,
    mkdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { writeNote, readNote } from '../src/files'
import { readSettings } from '../src/settings'
import { resetUiControl } from '../src/uiControl'
import { resetRelay, snapshot as relaySnapshot } from '../src/relay'
import { readRunRecords } from '../src/runRegistry'
import { searchPromptDeps } from '../src/searchPrompt'
import { makeSampleVault, tempDir, waitForFsQuiet } from './helpers'
import { WATCH_TEST_TIMEOUT_MS } from './support/vaultEvents'
import * as engine from '../src/engine'
import { configureParsedNotes, parsedNoteStats } from '../src/parsedNotes'
import { agentFetch, ownerFetch, ownerSocketUrl } from './support/ownerFetch'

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

test('GET /graph returns the merged brain graph', async () => {
    const { vault, memory } = await makeSampleVault()
    // The 3rd brain is gated on the daemon and sourced from <vault>/.daemon/memory.
    await writeNote(vault, '.settings', 'daemon:\n  enabled: true\n')
    await writeNote(
        vault,
        '.daemon/memory/michael-profile.md',
        'Profile of the user. He is working on [[internship]] and [[essay]].\n',
    )
    // Daemon enabled → boot + the debounced settings-change handler both run migrateDaemonState;
    // the module-level BISMUTH_DAEMON_DIR / BISMUTH_LEGACY_CLAUDE_BOT_DIR isolation above keeps
    // both off the real machine.
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // appConfig loads async at boot, so poll briefly until the daemon-gated 3rd brain lands.
        let g: any
        for (let i = 0; i < 40; i++) {
            g = await (await ownerFetch(`${base}/graph`)).json()
            if (g.nodes.some((n: any) => n.id === 'mem:michael-profile')) break
            await new Promise(r => setTimeout(r, 25))
        }
        const ids = g.nodes.map((n: any) => n.id)
        expect(ids).toContain('internship')
        expect(ids).toContain('mem:michael-profile')
        expect(g.edges).toContainEqual({
            from: 'mem:michael-profile',
            to: 'internship',
            kind: 'about',
        })

        const before = await (await ownerFetch(`${base}/file?path=essay.md`)).text()
        expect(before).toContain('Essay')

        const meta = await (await ownerFetch(`${base}/meta?path=housing.md`)).json()
        expect(meta).toEqual({
            status: 'in-progress',
            priority: 1,
            tags: ['logistics'],
        })
    } finally {
        server.stop(true)
    }
})

test('GET /graph loads when the daemon is on but its memory folder does not exist yet', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(vault, '.settings', 'daemon:\n  enabled: true\n')
    const memDir = join(vault, '.daemon', 'memory')
    const builds = spyOn(engine, 'buildGraph')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // appConfig loads async at boot: poll until a build has asked for the memory brain,
        // then the answer to that build must still be the vault graph.
        const res = await until(
            async () => {
                const r = await ownerFetch(`${base}/graph`)
                return { status: r.status, body: await r.text() }
            },
            r =>
                r.status !== 200 ||
                builds.mock.calls.some(c => c[1] === memDir),
        )
        expect(builds.mock.calls.some(c => c[1] === memDir)).toBe(true)
        expect(existsSync(memDir)).toBe(false)
        expect(res.status).toBe(200)
        const ids = JSON.parse(res.body).nodes.map((n: any) => n.id)
        expect(ids).toContain('internship')
        expect(ids.some((id: string) => id.startsWith('mem:'))).toBe(false)
    } finally {
        builds.mockRestore()
        server.stop(true)
    }
}, 20000)

test('GET /config returns the launch vault and memory paths', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const cfg = await (await ownerFetch(`${base}/config`)).json()
        expect(cfg).toEqual({ vault, memory })
    } finally {
        server.stop(true)
    }
})

test('GET /abs-path resolves a vault-relative path to an absolute one (404 when missing)', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const r = await ownerFetch(`${base}/abs-path?path=essay.md`)
        expect(r.status).toBe(200)
        const { path } = (await r.json()) as { path: string }
        expect(path).toBe(join(vault, 'essay.md'))

        const missing = await ownerFetch(`${base}/abs-path?path=does-not-exist.png`)
        expect(missing.status).toBe(404)
        // #38: never cache a miss — the file can be created/renamed into place moments later (a
        // pasted screenshot, a race with the file watcher), and a long-lived HTTP cache (a packaged
        // desktop app's WKWebView keeps one NSURLCache for its whole session, unlike a fresh dev
        // browser tab) could otherwise pin a stale 404 forever since 404 is heuristically cacheable
        // by default (RFC 9110 §15.3) absent an explicit Cache-Control.
        expect(missing.headers.get('cache-control')).toBe('no-store')
    } finally {
        server.stop(true)
    }
})

test("GET /asset streams a vault file's bytes; a miss is never cached (#38)", async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const r = await ownerFetch(`${base}/asset?path=essay.md`)
        expect(r.status).toBe(200)
        expect(await r.text()).toContain('Essay')
        // The hit path keeps its intentional short cache (re-opening a note shouldn't re-walk the
        // vault for filename-first resolution every time).
        expect(r.headers.get('cache-control')).toBe('private, max-age=60')

        const missing = await ownerFetch(`${base}/asset?path=does-not-exist.png`)
        expect(missing.status).toBe(404)
        // See the /abs-path case above: a "not found" asset must never be cached, or a client that
        // hit the miss before the file existed (or before a resolution bug was fixed) would keep
        // being served the stale 404 forever for that exact URL.
        expect(missing.headers.get('cache-control')).toBe('no-store')
    } finally {
        server.stop(true)
    }
})

test('GET /asset stamps a locked-down CSP on embedded .html (blocks vault exfil), not on other assets', async () => {
    const { vault, memory } = await makeSampleVault()
    // A self-contained interactive artifact (inline <script>) embedded via `![[viz.html]]`.
    writeFileSync(
        join(vault, 'viz.html'),
        "<!doctype html><body><script>document.body.textContent='hi'</script>",
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const html = await ownerFetch(`${base}/asset?path=viz.html`)
        expect(html.status).toBe(200)
        expect(html.headers.get('content-type')).toContain('text/html')
        const csp = html.headers.get('content-security-policy')
        // The load-bearing directives: `connect-src 'none'` kills fetch/XHR/WS (so a malicious
        // artifact can't read the unauthenticated ACAO:* API), and default-src/form-action lock the rest.
        expect(csp).toContain("connect-src 'none'")
        expect(csp).toContain("default-src 'none'")
        expect(csp).toContain("form-action 'none'")
        // …but inline scripts still run (the artifact must stay interactive).
        expect(csp).toContain("script-src 'unsafe-inline'")

        // A .md asset is served as plain text, never framed as a live document → no CSP.
        const md = await ownerFetch(`${base}/asset?path=essay.md`)
        expect(md.status).toBe(200)
        expect(md.headers.get('content-security-policy')).toBeNull()
    } finally {
        server.stop(true)
    }
})

test('relay ingest routes reject missing required fields', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (path: string, body: unknown) =>
        ownerFetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        expect((await post('/relay/session', { sessionId: 's1' })).status).toBe(
            400,
        ) // no terminalId
        expect(
            (await post('/relay/subagent/start', { agentId: 'a1' })).status,
        ).toBe(400) // no parentSessionId
    } finally {
        server.stop(true)
    }
})

// The GET /agent-graph route that used to render this end-to-end is gone (the agents graph was
// removed), but POST /relay/* itself must still survive — the relay plugin's hooks post here from
// every app terminal tab. This is the only remaining coverage that a well-formed POST actually
// reaches the registry (registerSession/startSubagent), asserted by reading relay.ts's own
// snapshot() directly rather than through a graph-shaped response.
test('POST /relay/session + /relay/subagent/start reach the relay registry', async () => {
    resetRelay()
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (path: string, body: unknown) =>
        ownerFetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        const sessionRes = await post('/relay/session', {
            sessionId: 'sess-1',
            terminalId: 'tab-1',
            cwd: '/x/my-proj',
        })
        expect(sessionRes.status).toBe(200)
        const subagentRes = await post('/relay/subagent/start', {
            parentSessionId: 'sess-1',
            agentId: 'ag-1',
            agentType: 'Explore',
        })
        expect(subagentRes.status).toBe(200)
        const snap = relaySnapshot()
        expect(snap.sessions).toContainEqual(
            expect.objectContaining({
                sessionId: 'sess-1',
                terminalId: 'tab-1',
                cwd: '/x/my-proj',
            }),
        )
        expect(snap.subagents).toContainEqual(
            expect.objectContaining({
                agentId: 'ag-1',
                parentSessionId: 'sess-1',
                agentType: 'Explore',
            }),
        )
    } finally {
        resetRelay()
        server.stop(true)
    }
})

// GET /relay/snapshot is the read side of the registry above, powering `bismuth relay list`.
// The owner sees the full registry, including RelaySubagent.lastMessage (its SubagentStop
// last_assistant_message — free-text output that may quote vault content). Everyone else gets
// redactSnapshot()'s projection instead of a blanket 403: `bismuth relay list` runs from a shell
// and never carries an owner token, so a blanket gate made the route unreachable by its only
// caller. The load-bearing assertion is the LAST one below — the raw response body must not
// contain the seeded content string at all, proving no leak rather than merely checking shape.
test('GET /relay/snapshot: owner gets the full snapshot, non-owner gets it redacted (no content leak)', async () => {
    resetRelay()
    const { vault, memory } = await makeSampleVault()
    // readRunRecords() below scans the WHOLE run registry dir; isolate it to a fresh tmp dir for
    // this test so it doesn't pay the real ~/.bismuth/run's accumulated-records cost (readRunRecords
    // documents this as measured multi-second on a large real directory).
    const prevRunDir = process.env.BISMUTH_RUN_DIR
    process.env.BISMUTH_RUN_DIR = tempDir('bismuth-relay-run-')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (path: string, body: unknown) =>
        ownerFetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
    const SECRET = 'SENTINEL-quotes-private-vault-note-xyz123'
    try {
        await post('/relay/session', {
            sessionId: 'sess-1',
            terminalId: 'tab-1',
            cwd: '/x/my-proj',
        })
        await post('/relay/subagent/start', {
            parentSessionId: 'sess-1',
            agentId: 'ag-1',
            agentType: 'Explore',
        })
        await post('/relay/subagent/stop', {
            agentId: 'ag-1',
            lastMessage: SECRET,
        })

        // Owner: full snapshot, lastMessage included.
        const token = readRunRecords().find(r => r.vault === vault)?.token
        expect(token).toBeTruthy()
        const withToken = await ownerFetch(`${base}/relay/snapshot`, {
            headers: { 'X-Bismuth-Token': token! },
        })
        expect(withToken.status).toBe(200)
        const ownerBody = await withToken.json()
        expect(ownerBody.sessions).toContainEqual(
            expect.objectContaining({
                sessionId: 'sess-1',
                terminalId: 'tab-1',
                cwd: '/x/my-proj',
            }),
        )
        expect(ownerBody.subagents).toContainEqual(
            expect.objectContaining({
                agentId: 'ag-1',
                parentSessionId: 'sess-1',
                agentType: 'Explore',
                lastMessage: SECRET,
            }),
        )

        // Non-owner (no token at all — the CLI's real posture): 200 with a redacted body, not 403.
        const noToken = await agentFetch(`${base}/relay/snapshot`)
        expect(noToken.status).toBe(200)
        const rawText = await noToken.text()
        // The one assertion that actually proves no leak: the seeded content string must not appear
        // anywhere in the raw response body, not just be absent from a parsed field.
        expect(rawText).not.toContain(SECRET)

        const nonOwnerBody = JSON.parse(rawText)
        expect(nonOwnerBody.sessions).toContainEqual(
            expect.objectContaining({
                sessionId: 'sess-1',
                terminalId: 'tab-1',
                cwd: '/x/my-proj',
            }),
        )
        const nonOwnerSub = nonOwnerBody.subagents.find(
            (s: { agentId: string }) => s.agentId === 'ag-1',
        )
        expect(nonOwnerSub).toMatchObject({
            agentId: 'ag-1',
            parentSessionId: 'sess-1',
            agentType: 'Explore',
            done: true,
        })
        expect('lastMessage' in nonOwnerSub).toBe(false)
    } finally {
        resetRelay()
        server.stop(true)
        if (prevRunDir === undefined) delete process.env.BISMUTH_RUN_DIR
        else process.env.BISMUTH_RUN_DIR = prevRunDir
    }
})

test('POST /set-properties applies batched frontmatter writes across notes in one request', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/set-properties`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                writes: [
                    { path: 'essay.md', key: 'status', value: 'Done' },
                    { path: 'essay.md', key: 'order', value: 2 }, // same note, folded into one read-modify-write
                    { path: 'housing.md', key: 'order', value: 0 },
                ],
            }),
        })
        expect(res.status).toBe(200)
        const essay = (await (
            await ownerFetch(`${base}/meta?path=essay.md`)
        ).json()) as Record<string, unknown>
        expect(essay.status).toBe('Done')
        expect(essay.order).toBe(2)
        const housing = (await (
            await ownerFetch(`${base}/meta?path=housing.md`)
        ).json()) as Record<string, unknown>
        expect(housing.order).toBe(0)
        // A vanished note in the batch is skipped, not fatal.
        const ok2 = await ownerFetch(`${base}/set-properties`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                writes: [
                    { path: 'nope-does-not-exist.md', key: 'x', value: 1 },
                    { path: 'essay.md', key: 'flag', value: true },
                ],
            }),
        })
        expect(ok2.status).toBe(200)
        expect(await ok2.json()).toEqual({
            skipped: ['nope-does-not-exist.md'],
        })
        expect(await res.json()).toEqual({ skipped: [] })
        const essay2 = (await (
            await ownerFetch(`${base}/meta?path=essay.md`)
        ).json()) as Record<string, unknown>
        expect(essay2.flag).toBe(true)
    } finally {
        server.stop(true)
    }
})

test('GET /daemon/snapshot returns crons + processes + daemon liveness (never throws)', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/daemon/snapshot`)
        expect(res.status).toBe(200)
        const snap = await res.json()
        expect(typeof snap.daemon.running).toBe('boolean')
        expect(typeof snap.daemon.label).toBe('string')
        expect(Array.isArray(snap.crons)).toBe(true)
        expect(Array.isArray(snap.processes)).toBe(true)
    } finally {
        server.stop(true)
    }
})

test('GET /daemon/pages + POST /daemon/pages/resolve round-trip end-to-end', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        '.daemon/pages/reply-drafts.md',
        `---\ntype: daemon-page\ntitle: "Reply drafts"\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    kind: primary\n    prompt: "Send it."\n  - id: discard\n    label: Discard\n    kind: danger\n---\n\nHi Jane\n`,
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const pages = await (await ownerFetch(`${base}/daemon/pages`)).json()
        expect(pages).toHaveLength(1)
        expect(pages[0]).toMatchObject({
            path: '.daemon/pages/reply-drafts.md',
            title: 'Reply drafts',
            status: 'pending',
        })

        // Dismiss (no daemon round-trip): resolves immediately, no trigger.
        const dismiss = await ownerFetch(`${base}/daemon/pages/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: '.daemon/pages/reply-drafts.md',
                actionId: 'discard',
            }),
        })
        expect(await dismiss.json()).toEqual({
            status: 'dismissed',
            alreadyResolved: false,
        })

        const after = await (await ownerFetch(`${base}/daemon/pages`)).json()
        expect(after[0].status).toBe('dismissed')

        // Unknown action → 400.
        const bad = await ownerFetch(`${base}/daemon/pages/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: '.daemon/pages/reply-drafts.md',
                actionId: 'nope',
            }),
        })
        expect(bad.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test('POST /daemon/pages/mark-failed force-writes failed with no daemon involvement', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        '.daemon/pages/stuck.md',
        `---\ntype: daemon-page\ntitle: Stuck\ncreatedAt: 2026-07-06T08:00:00.000Z\nactions:\n  - id: send\n    label: Send\n    prompt: go\n---\n\nbody\n`,
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/daemon/pages/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: '.daemon/pages/stuck.md',
                actionId: 'send',
            }),
        })
        let pages = await (await ownerFetch(`${base}/daemon/pages`)).json()
        expect(pages[0].status).toBe('working')

        const res = await ownerFetch(`${base}/daemon/pages/mark-failed`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: '.daemon/pages/stuck.md' }),
        })
        expect(res.ok).toBe(true)
        pages = await (await ownerFetch(`${base}/daemon/pages`)).json()
        expect(pages[0].status).toBe('failed')
    } finally {
        server.stop(true)
    }
})

test('GET /version returns { version: <number> }', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await (await ownerFetch(`${base}/version`)).json()
        expect(typeof res.version).toBe('number')
    } finally {
        server.stop(true)
    }
})

test('GET /file with missing path parameter returns 400', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/file`)
        expect(res.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test('GET /file with nonexistent file returns empty string with 200', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/file?path=nonexistent.md`)
        expect(res.status).toBe(200)
        const text = await res.text()
        expect(text).toBe('')
    } finally {
        server.stop(true)
    }
})

test('GET /file on an existing but unreadable path is an error, never an empty 200', async () => {
    // A `.draw` the server cannot read must not look like a brand-new empty drawing: the client
    // maps an empty body to a blank editable doc and the next autosave overwrites the real file.
    // A directory at the path fails the read with EISDIR on every platform and as any user.
    const { vault } = await makeSampleVault()
    mkdirSync(join(vault, 'locked.draw'))
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/file?path=locked.draw`)
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(await res.text()).not.toBe('')
    } finally {
        server.stop(true)
    }
})

test('OPTIONS request returns CORS headers', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/graph`, {
            method: 'OPTIONS',
            headers: { Origin: 'http://localhost:1420' },
        })
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:1420')
        expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET')
    } finally {
        server.stop(true)
    }
})

test('GET /meta with missing path parameter returns 400', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/meta`)
        expect(res.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test('GET /meta for nonexistent file returns empty object', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/meta?path=nonexistent.md`)
        const data = await res.json()
        expect(data).toEqual({})
    } finally {
        server.stop(true)
    }
})

test('GET /tree returns array of { path } entries', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/tree`)
        const entries = await res.json()
        expect(Array.isArray(entries)).toBe(true)
        expect(entries.every((e: any) => typeof e.path === 'string')).toBe(true)
        expect(entries.map((e: any) => e.path)).toContain('housing.md')
        expect(
            entries.every((e: any) => e.kind === 'file' || e.kind === 'dir'),
        ).toBe(true)
    } finally {
        server.stop(true)
    }
})

test("GET /tree surfaces a note's `icon` frontmatter", async () => {
    const dir = tempDir('bismuth-tree-icon-')
    await writeNote(dir, 'fire.md', '---\nicon: 🔥\n---\nhot')
    await writeNote(dir, 'plain.md', 'no frontmatter')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({
            path: 'fire.md',
            icon: '🔥',
            kind: 'file',
        })
        expect(entries).toContainEqual({ path: 'plain.md', kind: 'file' })
    } finally {
        server.stop(true)
    }
})

test('POST /folder-icon sets a directory icon surfaced on GET /tree', async () => {
    const dir = tempDir('bismuth-folder-icon-')
    await writeNote(dir, 'projects/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/folder-icon`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'projects', icon: 'Folder' }),
        })
        expect(res.status).toBe(200)

        const entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({
            path: 'projects',
            icon: 'Folder',
            kind: 'dir',
        })
    } finally {
        server.stop(true)
    }
})

test('POST /folder-icon with empty icon removes a previously-set directory icon', async () => {
    const dir = tempDir('bismuth-folder-icon-clear-')
    await writeNote(dir, 'projects/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (body: unknown) =>
        ownerFetch(`${base}/folder-icon`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        await post({ path: 'projects', icon: 'Folder' })
        let entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({
            path: 'projects',
            icon: 'Folder',
            kind: 'dir',
        })

        await post({ path: 'projects', icon: '' })
        entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({ path: 'projects', kind: 'dir' })
    } finally {
        server.stop(true)
    }
})

test('POST /folder-icon persists folderIcons into settings.yaml', async () => {
    const dir = tempDir('bismuth-folder-icon-persist-')
    await writeNote(dir, 'projects/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/folder-icon`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'projects', icon: 'Folder' }),
        })
        const res = await readSettings(dir)
        expect(res).not.toBeNull()
        expect(
            (res!.data.folderIcons as Record<string, unknown>).projects,
        ).toBe('Folder')
    } finally {
        server.stop(true)
    }
})

test('POST /folder-icon bumps the version so the sidebar refetches', async () => {
    const dir = tempDir('bismuth-folder-icon-ver-')
    await writeNote(dir, 'projects/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const v0 = (await (await ownerFetch(`${base}/version`)).json()).version
        await ownerFetch(`${base}/folder-icon`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'projects', icon: 'Folder' }),
        })
        const v1 = (await (await ownerFetch(`${base}/version`)).json()).version
        expect(v1).toBeGreaterThan(v0)
    } finally {
        server.stop(true)
    }
})

test('POST /folder-icon rejects a path that escapes the vault', async () => {
    const dir = tempDir('bismuth-folder-icon-esc-')
    await writeNote(dir, 'projects/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/folder-icon`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: '../escape', icon: 'Folder' }),
        })
        expect(res.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test('POST /folder-visibility sets a directory visibility surfaced on GET /tree, cascading to its files', async () => {
    const dir = tempDir('bismuth-folder-visibility-')
    await writeNote(dir, 'private/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'private', visibility: 'hidden' }),
        })
        expect(res.status).toBe(200)

        const entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({
            path: 'private',
            kind: 'dir',
            visibility: 'hidden',
            ownVisibility: 'hidden',
        })
        expect(entries).toContainEqual({
            path: 'private/a.md',
            kind: 'file',
            visibility: 'hidden',
        })
    } finally {
        server.stop(true)
    }
})

test('POST /move of a folder takes its visibility and icon along, on the very next GET /tree', async () => {
    const dir = tempDir('bismuth-folder-move-')
    await writeNote(dir, 'private/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (route: string, body: unknown) =>
        ownerFetch(`${base}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        await post('/folder-visibility', { path: 'private', visibility: 'hidden' })
        await post('/folder-icon', { path: 'private', icon: 'Lock' })
        expect((await post('/move', { from: 'private', to: 'diary' })).status).toBe(200)
        const entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({
            path: 'diary',
            kind: 'dir',
            icon: 'Lock',
            visibility: 'hidden',
            ownVisibility: 'hidden',
        })
        expect(entries).toContainEqual({ path: 'diary/a.md', kind: 'file', visibility: 'hidden' })
        expect(await readNote(dir, '.settings')).not.toContain('private')

        // through the trash and back
        await post('/move', { from: 'diary', to: '.trash/1-diary' })
        expect((await post('/restore', { trashPath: '.trash/1-diary', to: 'back' })).status).toBe(200)
        expect(await (await ownerFetch(`${base}/tree`)).json()).toContainEqual({
            path: 'back',
            kind: 'dir',
            icon: 'Lock',
            visibility: 'hidden',
            ownVisibility: 'hidden',
        })

        // an agent does not take the rule off a hidden folder, one with no files included
        await mkdir(join(dir, 'empty/inner'), { recursive: true })
        await post('/folder-visibility', { path: 'empty/inner', visibility: 'hidden' })
        for (const from of ['empty/inner', 'empty']) {
            const res = await ownerFetch(`${base}/move`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Bismuth-Channel': 'daemon' },
                body: JSON.stringify({ from, to: 'taken' }),
            })
            expect(res.status).toBe(403)
        }
        expect(await readNote(dir, '.settings')).toContain('empty/inner: hidden')
    } finally {
        server.stop(true)
    }
})

test('POST /folder-visibility with null visibility removes a previously-set directory visibility', async () => {
    const dir = tempDir('bismuth-folder-visibility-clear-')
    await writeNote(dir, 'private/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (body: unknown) =>
        ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        await post({ path: 'private', visibility: 'hidden' })
        let entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({
            path: 'private',
            kind: 'dir',
            visibility: 'hidden',
            ownVisibility: 'hidden',
        })

        await post({ path: 'private', visibility: null })
        entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({ path: 'private', kind: 'dir' })
        expect(entries).toContainEqual({ path: 'private/a.md', kind: 'file' })
    } finally {
        server.stop(true)
    }
})

test('POST /folder-visibility clears a hand-written rule naming the folder in another Unicode form', async () => {
    const dir = tempDir('bismuth-folder-visibility-fold-')
    const nfc = 'caf\u00e9'
    const nfd = 'cafe\u0301'
    await writeNote(dir, `${nfc}/a.md`, 'x')
    await writeNote(dir, '.settings', `folderVisibility:\n  "${nfd}/": hidden\n`)
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (body: unknown) =>
        ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        expect((await post({ path: nfc, visibility: null })).status).toBe(200)
        const settings = await Bun.file(join(dir, '.settings')).text()
        expect(settings.normalize('NFC')).not.toContain(nfc)
        const entries = (await (await ownerFetch(`${base}/tree`)).json()) as { path: string; visibility?: string }[]
        expect(entries.filter(e => e.visibility !== undefined)).toEqual([])
    } finally {
        server.stop(true)
    }
})

test('POST /folder-visibility persists folderVisibility into settings.yaml', async () => {
    const dir = tempDir('bismuth-folder-visibility-persist-')
    await writeNote(dir, 'private/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'private', visibility: 'hidden' }),
        })
        const res = await readSettings(dir)
        expect(res).not.toBeNull()
        expect(
            (res!.data.folderVisibility as Record<string, unknown>).private,
        ).toBe('hidden')
    } finally {
        server.stop(true)
    }
})

test('POST /folder-visibility bumps the version so the sidebar refetches', async () => {
    const dir = tempDir('bismuth-folder-visibility-ver-')
    await writeNote(dir, 'private/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const v0 = (await (await ownerFetch(`${base}/version`)).json()).version
        await ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'private', visibility: 'hidden' }),
        })
        const v1 = (await (await ownerFetch(`${base}/version`)).json()).version
        expect(v1).toBeGreaterThan(v0)
    } finally {
        server.stop(true)
    }
})

test('POST /folder-visibility rejects a path that escapes the vault', async () => {
    const dir = tempDir('bismuth-folder-visibility-esc-')
    await writeNote(dir, 'private/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: '../escape', visibility: 'hidden' }),
        })
        expect(res.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test('POST /folder-visibility rejects a value outside the two-literal union', async () => {
    const dir = tempDir('bismuth-folder-visibility-badval-')
    await writeNote(dir, 'private/a.md', 'x')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'private', visibility: 'all' }),
        })
        expect(res.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test("GET /tree: an explicit file-level visibility overrides an ancestor folder's setting", async () => {
    const dir = tempDir('bismuth-visibility-override-')
    await writeNote(dir, 'private/a.md', 'x')
    await writeNote(dir, 'private/exposed.md', '---\nvisibility: all\n---\nx')
    const server = createServer({ vault: dir, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/folder-visibility`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'private', visibility: 'hidden' }),
        })
        const entries = await (await ownerFetch(`${base}/tree`)).json()
        expect(entries).toContainEqual({
            path: 'private/a.md',
            kind: 'file',
            visibility: 'hidden',
        })
        // The explicit "all" override means no visibility key at all (omitted, like icon).
        expect(entries).toContainEqual({
            path: 'private/exposed.md',
            kind: 'file',
        })
    } finally {
        server.stop(true)
    }
})

test('GET /vault-data returns a row per note with file meta + frontmatter', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const rows = await (await ownerFetch(`${base}/vault-data`)).json()
        expect(Array.isArray(rows)).toBe(true)
        const housing = rows.find((r: any) => r.file.name === 'housing')
        expect(housing).toBeDefined()
        expect(housing.note.status).toBe('in-progress')
        expect(housing.file.tags).toContain('logistics')
    } finally {
        server.stop(true)
    }
})

test('PUT /file writes file and returns ok', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'test-write.md',
                contents: 'New content',
            }),
        })
        const text = await res.text()
        expect(text).toBe('ok')
    } finally {
        server.stop(true)
    }
})

// #46 — data-loss bug: an autosave racing an external writer to the same file used to silently
// clobber whichever side wrote last. PUT /file's optional `baseText` optimistic-concurrency guard
// closes that: a write whose expected prior content no longer matches disk is rejected (409) with
// the current on-disk content instead of overwriting it.
test('PUT /file with matching baseText writes normally', async () => {
    const { vault } = await makeSampleVault()
    await writeNote(vault, 'concurrent.md', 'original content\n')
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'concurrent.md',
                contents: 'edited content\n',
                baseText: 'original content\n',
            }),
        })
        expect(res.status).toBe(200)
        expect(await readNote(vault, 'concurrent.md')).toBe('edited content\n')
    } finally {
        server.stop(true)
    }
})

test('PUT /file with stale baseText 409s with current on-disk content and does NOT overwrite', async () => {
    const { vault } = await makeSampleVault()
    await writeNote(vault, 'concurrent.md', 'original content\n')
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Simulate an external writer (e.g. a CLI process, or the daemon) editing the file AFTER the
        // client last read it but BEFORE the client's autosave PUT lands.
        await writeNote(vault, 'concurrent.md', 'externally edited content\n')

        const res = await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            // The client still believes the file holds the ORIGINAL content it loaded.
            body: JSON.stringify({
                path: 'concurrent.md',
                contents: 'locally edited content\n',
                baseText: 'original content\n',
            }),
        })
        expect(res.status).toBe(409)
        const body = await res.json()
        expect(body.current).toBe('externally edited content\n')
        // The external writer's content must survive untouched — this is the exact mechanism that
        // used to silently revert a live, concurrently-edited vault file.
        expect(await readNote(vault, 'concurrent.md')).toBe(
            'externally edited content\n',
        )
    } finally {
        server.stop(true)
    }
})

test('PUT /file without baseText writes unconditionally (unchanged legacy behavior)', async () => {
    const { vault } = await makeSampleVault()
    await writeNote(vault, 'concurrent.md', 'original content\n')
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await writeNote(vault, 'concurrent.md', 'externally edited content\n')
        const res = await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'concurrent.md',
                contents: 'locally edited content\n',
            }),
        })
        expect(res.status).toBe(200)
        expect(await readNote(vault, 'concurrent.md')).toBe(
            'locally edited content\n',
        )
    } finally {
        server.stop(true)
    }
})

test('POST /backup schedules a coalesced snapshot', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/backup`, { method: 'POST' })
        const data = await res.json()
        // Backups are now debounced/coalesced (not committed synchronously), so the route just
        // acknowledges it scheduled one.
        expect(data.scheduled).toBe(true)
    } finally {
        server.stop(true)
    }
})

test('GET /graph does not emit a synthetic self node', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const g = await (await ownerFetch(`${base}/graph`)).json()
        expect(g.nodes.some((n: any) => n.id === 'self')).toBe(false)
        expect(g.nodes.some((n: any) => n.kind === 'self')).toBe(false)
    } finally {
        server.stop(true)
    }
})

test('graph caching: second request returns same graph without rebuild', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const first = await (await ownerFetch(`${base}/graph`)).json()
        const second = await (await ownerFetch(`${base}/graph`)).json()
        expect(first.nodes.length).toBe(second.nodes.length)
        expect(first.edges.length).toBe(second.edges.length)
    } finally {
        server.stop(true)
    }
})

test('version increments are consistent', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const v1 = await (await ownerFetch(`${base}/version`)).json()
        const v2 = await (await ownerFetch(`${base}/version`)).json()
        expect(v1.version).toBeLessThanOrEqual(v2.version)
    } finally {
        server.stop(true)
    }
})

test('config endpoint returns vault and memory paths', async () => {
    const server = createServer({
        vault: '/custom/vault',
        memory: '/custom/memory',
        port: 0,
    })
    const base = `http://localhost:${server.port}`
    try {
        const cfg = await (await ownerFetch(`${base}/config`)).json()
        expect(cfg.vault).toBe('/custom/vault')
        expect(cfg.memory).toBe('/custom/memory')
    } finally {
        server.stop(true)
    }
})

test('config endpoint handles undefined memory', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const cfg = await (await ownerFetch(`${base}/config`)).json()
        expect(cfg.memory).toBeNull()
    } finally {
        server.stop(true)
    }
})

test('POST /create then /move then /delete then /restore round-trips a file', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const post = (path: string, body: unknown) =>
        ownerFetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        expect(
            (await post('/create', { path: 'fresh.md', kind: 'file' })).status,
        ).toBe(200)
        let paths = (await (await ownerFetch(`${base}/tree`)).json()).map(
            (e: any) => e.path,
        )
        expect(paths).toContain('fresh.md')

        expect(
            (await post('/move', { from: 'fresh.md', to: 'renamed.md' }))
                .status,
        ).toBe(200)
        paths = (await (await ownerFetch(`${base}/tree`)).json()).map(
            (e: any) => e.path,
        )
        expect(paths).toContain('renamed.md')
        expect(paths).not.toContain('fresh.md')

        const { trashPath } = await (
            await post('/delete', { path: 'renamed.md' })
        ).json()
        expect(typeof trashPath).toBe('string')
        paths = (await (await ownerFetch(`${base}/tree`)).json()).map(
            (e: any) => e.path,
        )
        expect(paths).not.toContain('renamed.md')

        expect(
            (await post('/restore', { trashPath, to: 'renamed.md' })).status,
        ).toBe(200)
        paths = (await (await ownerFetch(`${base}/tree`)).json()).map(
            (e: any) => e.path,
        )
        expect(paths).toContain('renamed.md')
    } finally {
        server.stop(true)
    }
})

test('POST /create returns 409 on collision', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'essay.md', kind: 'file' }),
        })
        expect(res.status).toBe(409)
    } finally {
        server.stop(true)
    }
})

test('POST /set-property writes a frontmatter key reflected in /vault-data and /meta', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // housing.md starts at status: in-progress — flip it to done.
        const res = await ownerFetch(`${base}/set-property`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'housing.md',
                key: 'status',
                value: 'done',
            }),
        })
        expect(res.status).toBe(200)

        const rows = await (await ownerFetch(`${base}/vault-data`)).json()
        const housing = rows.find((r: any) => r.file.name === 'housing')
        expect(housing.note.status).toBe('done')
        // other keys are preserved
        expect(housing.note.priority).toBe(1)

        const meta = await (await ownerFetch(`${base}/meta?path=housing.md`)).json()
        expect(meta.status).toBe('done')
    } finally {
        server.stop(true)
    }
})

test('POST /set-property bumps the version so views refetch', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const v0 = (await (await ownerFetch(`${base}/version`)).json()).version
        await ownerFetch(`${base}/set-property`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'essay.md',
                key: 'status',
                value: 'todo',
            }),
        })
        const v1 = (await (await ownerFetch(`${base}/version`)).json()).version
        expect(v1).toBeGreaterThan(v0)
    } finally {
        server.stop(true)
    }
})

test("POST /set-property returns 404 for a path that doesn't exist (no silent create)", async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/set-property`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'no-such-note.md',
                key: 'status',
                value: 'todo',
            }),
        })
        expect(res.status).toBe(404)
        // The endpoint must NOT have created the file as a side effect.
        expect(await Bun.file(`${vault}/no-such-note.md`).exists()).toBe(false)
    } finally {
        server.stop(true)
    }
})

test('POST /delete-property removes a frontmatter key, keeping the others', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/delete-property`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'housing.md', key: 'priority' }),
        })
        expect(res.status).toBe(200)
        const meta = await (await ownerFetch(`${base}/meta?path=housing.md`)).json()
        expect(meta.priority).toBeUndefined()
        expect(meta.status).toBe('in-progress') // siblings preserved
    } finally {
        server.stop(true)
    }
})

test('POST /delete-property drops the whole block when removing the last key (no empty fence)', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await writeNote(
            vault,
            'iconned.md',
            '---\nicon: House\n---\n# Title\n\nbody\n',
        )
        const res = await ownerFetch(`${base}/delete-property`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: 'iconned.md', key: 'icon' }),
        })
        expect(res.status).toBe(200)
        const raw = await readNote(vault, 'iconned.md')
        expect(raw).toBe('# Title\n\nbody\n')
        expect(raw).not.toContain('---')
    } finally {
        server.stop(true)
    }
})

test('POST /move bumps the version so the sidebar refetches', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const v0 = (await (await ownerFetch(`${base}/version`)).json()).version
        await ownerFetch(`${base}/move`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: 'essay.md', to: 'essay2.md' }),
        })
        const v1 = (await (await ownerFetch(`${base}/version`)).json()).version
        expect(v1).toBeGreaterThan(v0)
    } finally {
        server.stop(true)
    }
})

test('GET /cards/decks returns decks with due counts', async () => {
    const vault = tempDir('bismuth-srs-srv-')
    const memory = tempDir('bismuth-srs-mem-')
    await writeNote(vault, 'm.md', '#flashcards/math\n\n2+2::4')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const decks = await (await ownerFetch(`${base}/cards/decks`)).json()
        expect(decks.find((d: any) => d.name === 'math').due).toBe(1)
    } finally {
        server.stop(true)
    }
})

test('GET /cards/due returns due cards; POST /cards/review schedules them', async () => {
    const vault = tempDir('bismuth-srs-srv2-')
    const memory = tempDir('bismuth-srs-mem2-')
    await writeNote(vault, 'm.md', '#flashcards\n\n2+2::4')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const due = await (await ownerFetch(`${base}/cards/due`)).json()
        expect(due.length).toBe(1)
        const id = due[0].id
        const res = await ownerFetch(`${base}/cards/review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, response: 'good' }),
        })
        expect(res.ok).toBe(true)
        const text = await readNote(vault, 'm.md')
        expect(text).toContain('<!--SR:')
    } finally {
        server.stop(true)
    }
})

test('GET /cards/all returns every card regardless of due date', async () => {
    const vault = tempDir('bismuth-srs-all-')
    const memory = tempDir('bismuth-srs-all-mem-')
    await writeNote(
        vault,
        'm.md',
        '#flashcards\n\na::b\n\nc::d <!--SR:!2099-01-01,5,250-->',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const all = await (await ownerFetch(`${base}/cards/all`)).json()
        expect(all.length).toBe(2)
    } finally {
        server.stop(true)
    }
})

test('POST /cards/review with an unknown card id returns 404', async () => {
    const vault = tempDir('bismuth-srs-bad-')
    const memory = tempDir('bismuth-srs-bad-mem-')
    await writeNote(vault, 'm.md', '#flashcards\n\na::b')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/cards/review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: 'm.md::99::0', response: 'good' }),
        })
        expect(res.status).toBe(404)
    } finally {
        server.stop(true)
    }
})

test('GET /cards/note returns all cards for one note (tagless ok)', async () => {
    const vault = tempDir('bismuth-srs-note-')
    const memory = tempDir('bismuth-srs-note-mem-')
    await writeNote(vault, 'n.md', 'a::b\n\nc::d')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const cards = await (
            await ownerFetch(`${base}/cards/note?path=${encodeURIComponent('n.md')}`)
        ).json()
        expect(cards.length).toBe(2)
    } finally {
        server.stop(true)
    }
})

import { initializeSettings, SETTINGS_SEED } from '../src/settings'
import { rmSync, existsSync } from 'node:fs'

test('GET /settings returns parsed app settings with defaults', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const s = await (await ownerFetch(`${base}/settings`)).json()
        expect(s.appearance.theme).toBe('ink')
        expect(s.graph.graphLabelHubCount).toBe(10)
        expect(s.properties).toBeUndefined()
    } finally {
        server.stop(true)
    }
})

test('GET /schema returns the property registry from settings.yaml', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        '.settings',
        'properties:\n  due: date\n  rating: number\n',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const schema = await (await ownerFetch(`${base}/schema`)).json()
        expect(schema.due.type).toBe('date')
        expect(schema.rating.type).toBe('number')
    } finally {
        server.stop(true)
    }
})

test('createServer writes a settings.yaml on boot when missing', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    try {
        // initializeSettings is fire-and-forget on boot; allow the write to land.
        await initializeSettings(vault) // idempotent — ensures the file is present
        const exists = await Bun.file(join(vault, '.settings')).exists()
        expect(exists).toBe(true)
    } finally {
        server.stop(true)
    }
})

test('GET /file writes the sparse settings seed when missing at read time', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Defeat the fire-and-forget boot init so the file is genuinely absent at the
        // moment of the read — the exact state a stale/never-booted server leaves behind.
        await initializeSettings(vault) // drain any pending boot write deterministically
        rmSync(join(vault, '.settings'))
        const res = await ownerFetch(`${base}/file?path=.settings`)
        const text = await res.text()
        expect(res.status).toBe(200)
        expect(text).toBe(SETTINGS_SEED) // the seed's header, not a blank editor — and no keys
        expect(existsSync(join(vault, '.settings'))).toBe(true) // recreated on disk
    } finally {
        server.stop(true)
    }
})

test('editing settings.yaml refreshes GET /schema without restart', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(vault, '.settings', 'properties:\n  due: date\n')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const before = await (await ownerFetch(`${base}/schema`)).json()
        expect(before.due.type).toBe('date')
        expect(before.rating).toBeUndefined()

        // Rewrite via PUT /file (the path the frontend uses, as the owner) then poll the schema.
        const token = readRunRecords().find(r => r.vault === vault)?.token
        await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-Bismuth-Token': token!,
            },
            body: JSON.stringify({
                path: '.settings',
                contents: 'properties:\n  rating: number\n',
            }),
        })

        const after = await (await ownerFetch(`${base}/schema`)).json()
        expect(after.rating.type).toBe('number')
        expect(after.due).toBeUndefined()
    } finally {
        server.stop(true)
    }
})

test('GET /base returns config + rows for a type:base file', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'Cal.md',
        '---\ntype: base\nview: calendar\n---\n\n| title | date |\n| --- | --- |\n| X | 2026-06-01 |',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/base?file=Cal.md`)
        expect(res.status).toBe(200)
        const data = await res.json()
        expect(data.config.view.type).toBe('calendar')
        expect(data.rows[0].note.title).toBe('X')
        const missing = await ownerFetch(`${base}/base?file=Nope.md`)
        expect(missing.status).toBe(404)
    } finally {
        server.stop(true)
    }
})

test('POST /row/update edits a base row and bumps version', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'Cal.md',
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const v0 = (await (await ownerFetch(`${base}/version`)).json()).version
        const res = await ownerFetch(`${base}/row/update`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                file: 'Cal.md',
                index: 0,
                note: { id: 1, title: 'Z' },
            }),
        })
        expect(res.ok).toBe(true)
        const data = await (await ownerFetch(`${base}/base?file=Cal.md`)).json()
        expect(data.rows[0].note.title).toBe('Z')
        const v1 = (await (await ownerFetch(`${base}/version`)).json()).version
        expect(v1).toBeGreaterThan(v0)
    } finally {
        server.stop(true)
    }
})

test('POST /row/update appends a new row when index is null', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'Cal.md',
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/row/update`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                file: 'Cal.md',
                index: null,
                note: { id: 2, title: 'B' },
            }),
        })
        const data = await (await ownerFetch(`${base}/base?file=Cal.md`)).json()
        expect(data.rows.length).toBe(2)
        expect(data.rows[1].note.title).toBe('B')
    } finally {
        server.stop(true)
    }
})

// The two guards below exist because `JSON.stringify` DROPS an undefined value, so a client
// holding a row with no `index` sends a body with no `index` key at all. Coercing that was
// silent data loss on both routes: update computed `index ?? null` → null and appended a
// DUPLICATE of the row the user was editing, and delete passed its bounds check (every
// comparison with NaN is false) then `splice(undefined, 1)` → `splice(0, 1)`, removing the
// FIRST row whichever one the user meant.
test('POST /row/update rejects a missing index instead of appending a duplicate', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'Cal.md',
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/row/update`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                file: 'Cal.md',
                note: { id: 1, title: 'Z' },
            }),
        })
        expect(res.status).toBe(400)
        const data = await (await ownerFetch(`${base}/base?file=Cal.md`)).json()
        expect(data.rows.length).toBe(1)
        expect(data.rows[0].note.title).toBe('A')
    } finally {
        server.stop(true)
    }
})

test('POST /row/delete rejects a missing index instead of deleting row 0', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'Cal.md',
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |\n| 2 | B |',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/row/delete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file: 'Cal.md' }),
        })
        expect(res.status).toBe(400)
        const data = await (await ownerFetch(`${base}/base?file=Cal.md`)).json()
        expect(data.rows.length).toBe(2)
        expect(data.rows[0].note.title).toBe('A')
    } finally {
        server.stop(true)
    }
})

test('POST /row/update rejects a non-integer NUMBER, not just a missing key', async () => {
    // `typeof index !== 'number'` alone catches an omitted key and a string by accident, so
    // dropping the Number.isInteger half left every test green. 2.5 is the case that needs
    // it: a number, and rows[2.5] = row sets a non-index property — the edit vanishes while
    // the file is rewritten as if it landed.
    const { vault, memory } = await makeSampleVault()
    const body =
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |'
    await writeNote(vault, 'Cal.md', body)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        for (const index of [2.5, 0.5]) {
            const res = await ownerFetch(`${base}/row/update`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    file: 'Cal.md',
                    index,
                    note: { id: 1, title: 'Z' },
                }),
            })
            expect(res.status).toBe(400)
            // The message pins WHICH layer refused, and that matters beyond mutation
            // coverage: upsertRow's own range check would also reject 2.5, but it would say
            // "out of range" — and 2.5 is not out of range, it is not an index at all.
            expect(await res.text()).toMatch(/must be an integer/)
        }
        expect(await readNote(vault, 'Cal.md')).toBe(body)
    } finally {
        server.stop(true)
    }
})

test('POST /row/delete removes the row the caller named, and only that one', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'Cal.md',
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |\n| 2 | B |\n| 3 | C |',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/row/delete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file: 'Cal.md', index: 1 }),
        })
        expect(res.ok).toBe(true)
        const data = await (await ownerFetch(`${base}/base?file=Cal.md`)).json()
        // the MIDDLE row went, which is the thing a splice(0, 1) bug would have hidden
        expect(
            data.rows.map((r: { note: { title: string } }) => r.note.title),
        ).toEqual(['A', 'C'])
    } finally {
        server.stop(true)
    }
})

test('POST /row/reorder rejects a missing index instead of moving row 0', async () => {
    const { vault, memory } = await makeSampleVault()
    const body =
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |\n| 2 | B |\n| 3 | C |'
    await writeNote(vault, 'Cal.md', body)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/row/reorder`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file: 'Cal.md', to: 2 }),
        })
        expect(res.status).toBe(400)
        expect(await readNote(vault, 'Cal.md')).toBe(body)
    } finally {
        server.stop(true)
    }
})

// Values whose text in the file, in core and in the JSON the app gets are three different things.
const ODD_BASES = {
    'Odd.md':
        '---\ntype: base\nview: table\n---\n\n- id: 1\n- id: 9007199254740993\n  day: 2026-10-08\n  at: 2026-10-08T09:00:00Z\n  none: ~\n  nan: .nan\n  tags: [a, { b: 1.50 }]\n  text: "007"\n',
    'Odd.base.jsonl':
        '{"type":"base","view":"table"}\n{"id":1}\n{"id":9007199254740993,"day":"2026-10-08","none":null,"f":1.50,"tags":["a",{"b":2}]}\n',
}
for (const [file, text] of Object.entries(ODD_BASES))
    test(`a row sent back as /base answered it is found again: ${file}`, async () => {
        const { vault, memory } = await makeSampleVault()
        await writeNote(vault, file, text)
        const server = createServer({ vault, memory, port: 0 })
        const base = `http://localhost:${server.port}`
        const post = (path: string, body: unknown) =>
            ownerFetch(`${base}${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            })
        try {
            const { rows } = await (await ownerFetch(`${base}/base?file=${file}`)).json()
            const was = rows[1].note
            // named by the wrong place, so only what it reads can lead to it
            expect((await post('/row/reorder', { file, from: 5, to: 0, was })).status).toBe(200)
            const moved = await readNote(vault, file)
            expect(moved.indexOf('9007199254740993')).toBeLessThan(moved.search(/id"?: ?1\b/))
            expect((await post('/row/update', { file, index: 1, note: { ...rows[1].note, seen: true }, was })).status).toBe(200)
            // it reads otherwise now, so what was read before leads nowhere
            const before = await readNote(vault, file)
            for (const [path, body] of [
                ['/row/update', { file, index: 0, note: { id: 5 }, was }],
                ['/rows/update', { file, updates: [{ index: 0, note: { id: 5 }, was }] }],
                ['/row/delete', { file, index: 0, was }],
                ['/row/reorder', { file, from: 0, to: 1, was }],
                ['/cards/review', { file, index: 0, response: 'good', was }],
            ] as const) {
                const res = await post(path, body)
                expect([path, res.status]).toEqual([path, 409])
            }
            expect((await post('/row/delete', { file, index: 0, was: 'x' })).status).toBe(400)
            expect((await post('/row/delete', { file, index: 0, was: [{ id: 1 }] })).status).toBe(400)
            expect(await readNote(vault, file)).toBe(before)
        } finally {
            server.stop(true)
        }
    })

test('POST /cards/review follows its row and answers with it as it now reads', async () => {
    const { vault, memory } = await makeSampleVault()
    const card = { front: '2+2', back: 4 }
    await writeNote(vault, 'D.base.jsonl', `{"type":"base","view":"flashcards"}\n{"front":"new"}\n${JSON.stringify(card)}\n`)
    const server = createServer({ vault, memory, port: 0 })
    try {
        const res = await ownerFetch(`http://localhost:${server.port}/cards/review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file: 'D.base.jsonl', index: 0, response: 'good', was: card }),
        })
        const { note } = await res.json()
        expect(note).toMatchObject(card)
        expect(note.due).toBeTruthy()
        const lines = (await readNote(vault, 'D.base.jsonl')).trim().split('\n')
        expect(lines[1]).toBe('{"front":"new"}')
        expect(JSON.parse(lines[2])).toEqual(note)
    } finally {
        server.stop(true)
    }
})

test('POST /cards/review (row-based) advances a flashcard base row', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'Deck.md',
        '---\ntype: base\nview: flashcards\n---\n\n| front | back | due | ease | interval |\n| --- | --- | --- | --- | --- |\n| 2+2 | 4 |  | 250 | 0 |',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/cards/review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                file: 'Deck.md',
                index: 0,
                response: 'good',
            }),
        })
        expect(res.ok).toBe(true)
        const data = await (await ownerFetch(`${base}/base?file=Deck.md`)).json()
        // FSRS (the only scheduler): a new card graded good is due in two days.
        expect(data.rows[0].note.interval).toBe(2)
        expect(typeof data.rows[0].note.due).toBe('string')
        expect(typeof data.rows[0].note.dueStability).toBe('number')
    } finally {
        server.stop(true)
    }
})

test('POST /rows resolves a scoped-tasks spec via base composition', async () => {
    const vault = tempDir('bismuth-rows-')
    const memory = tempDir('bismuth-rows-mem-')
    await writeNote(
        vault,
        'Keep.md',
        '---\ntype: base\nsource: notes\nwhere: file.hasTag("keep")\n---\n',
    )
    await writeNote(
        vault,
        'keep/x.md',
        '---\ntags: [keep]\n---\n- [ ] scoped task',
    )
    await writeNote(vault, 'other/y.md', '- [ ] unscoped task')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const rows = await (
            await ownerFetch(`${base}/rows`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    spec: { kind: 'tasks', from: '[[Keep]]' },
                }),
            })
        ).json()
        expect(rows.map((r: any) => r.note.description)).toEqual([
            'scoped task',
        ])
    } finally {
        server.stop(true)
    }
})

/** JSON headers carrying the owner token of the server running on `vault` (its run record). */
const ownerJsonHeaders = (vault: string) => ({
    'Content-Type': 'application/json',
    'X-Bismuth-Token': readRunRecords().find(r => r.vault === vault)?.token ?? '',
})

test('POST /set-setting and POST /open-folder refuse a request without the owner token', async () => {
    const { vault } = await makeSampleVault()
    await writeNote(vault, '.settings', 'appearance:\n  theme: ink\n')
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const post = (path: string, body: unknown) =>
            agentFetch(`${base}${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            })
        const set = await post('/set-setting', {
            path: ['appearance', 'theme'],
            value: 'light',
        })
        expect(set.status).toBe(403)
        expect(await readNote(vault, '.settings')).toContain('theme: ink')
        const open = await post('/open-folder', { folder: vault })
        expect(open.status).toBe(403)
    } finally {
        server.stop(true)
    }
})

test('POST /set-setting merges one key and preserves the rest of settings.yaml', async () => {
    const { vault } = await makeSampleVault()
    // Seed a settings.yaml with a comment + a custom key + the properties registry.
    await writeNote(
        vault,
        '.settings',
        '# my settings\nappearance:\n  theme: ink\n  myCustom: 7\nproperties:\n  due: date\n',
    )
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/set-setting`, {
            method: 'POST',
            headers: ownerJsonHeaders(vault),
            body: JSON.stringify({
                path: ['appearance', 'uiFont'],
                value: 'Monaspace Neon',
            }),
        })
        expect(res.status).toBe(200)

        const settings = await (await ownerFetch(`${base}/settings`)).json()
        expect(settings.appearance.uiFont).toBe('Monaspace Neon') // changed key
        expect(settings.appearance.theme).toBe('ink') // reconciled default present

        const raw = await readNote(vault, '.settings')
        expect(raw).toContain('# my settings') // comment preserved
        expect(raw).toContain('myCustom: 7') // unknown key preserved
        expect(raw).toContain('due: date') // properties registry preserved
    } finally {
        server.stop(true)
    }
})

test('POST /set-setting rejects a non-array path with 400', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/set-setting`, {
            method: 'POST',
            headers: ownerJsonHeaders(vault),
            body: JSON.stringify({ path: 'appearance.theme', value: 'light' }),
        })
        expect(res.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test('GET /templates lists .md files in the templates folder', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(vault, 'Templates/Daily.md', '# {{date}}\n')
    await writeNote(vault, 'Templates/Meeting.md', '# Meeting\n')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const list = await (await ownerFetch(`${base}/templates`)).json()
        const names = list.map((t: any) => t.name).sort()
        expect(names).toEqual(['Daily', 'Meeting'])
        expect(list.find((t: any) => t.name === 'Daily').path).toBe(
            'Templates/Daily.md',
        )
    } finally {
        server.stop(true)
    }
})

test('GET /templates returns [] when the folder is absent', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const list = await (await ownerFetch(`${base}/templates`)).json()
        expect(list).toEqual([])
    } finally {
        server.stop(true)
    }
})

test("POST /daily-note creates today's note from the template, then reopens it without clobbering", async () => {
    const vault = tempDir('bismuth-daily-')
    await writeNote(
        vault,
        '.settings',
        [
            'dailyNotes:',
            '  - id: journal',
            '    label: Journal',
            '    icon: BookOpen',
            '    folder: Journal',
            '    fileName: "{{date}} journal"',
            '    template: Templates/Journal.md',
        ].join('\n'),
    )
    await writeNote(vault, 'Templates/Journal.md', '# {{title}}\n\n')
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const call = (id: string) =>
        ownerFetch(`${base}/daily-note`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id }),
        })
    try {
        const r1 = await (await call('journal')).json()
        expect(r1.created).toBe(true)
        expect(r1.path).toMatch(/^Journal\/\d{4}-\d{2}-\d{2} journal\.md$/)
        const titleBase = r1.path.replace(/^Journal\//, '').replace(/\.md$/, '')
        expect(await readNote(vault, r1.path)).toBe(`# ${titleBase}\n\n`)

        await writeNote(vault, r1.path, 'my entry') // user edits today's note
        const r2 = await (await call('journal')).json() // pressing again must reopen, not clobber
        expect(r2).toEqual({ path: r1.path, created: false })
        expect(await readNote(vault, r1.path)).toBe('my entry')

        const r3 = await call('does-not-exist') // unknown id → 400
        expect(r3.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test('GET /graph/views returns 2nd/3rd-brain view layouts', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const views = await ownerFetch(`${base}/graph/views`).then(r => r.json())
        expect(views).toHaveProperty('second')
        expect(views).toHaveProperty('third')
        expect(typeof views.second.pos3d).toBe('object')
        expect(typeof views.second.pos2d).toBe('object')
        expect(typeof views.third.pos3d).toBe('object')
        expect(typeof views.third.pos2d).toBe('object')
    } finally {
        server.stop(true)
    }
})

test('after /graph/views, /graph includes the view layouts', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/graph/views`).then(r => r.json())
        const g = await ownerFetch(`${base}/graph`).then(r => r.json())
        expect(g.views).toBeDefined()
        expect(g.views.second).toBeDefined()
        expect(g.views.third).toBeDefined()
    } finally {
        server.stop(true)
    }
})

test('GET /graph is consistent across concurrent requests', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const [a, b] = await Promise.all([
            ownerFetch(`${base}/graph`).then(r => r.json()),
            ownerFetch(`${base}/graph`).then(r => r.json()),
        ])
        expect(a.nodes.length).toBe(b.nodes.length)
        expect(a.edges.length).toBe(b.edges.length)
    } finally {
        server.stop(true)
    }
})

test('a structural mutation invalidates the cached /graph', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const before = await ownerFetch(`${base}/graph`).then(r => r.json())
        await ownerFetch(`${base}/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'brand-new-note-mutation-test.md',
                kind: 'file',
            }),
        })
        const after = await ownerFetch(`${base}/graph`).then(r => r.json())
        expect(after.nodes.length).toBe(before.nodes.length + 1)
    } finally {
        server.stop(true)
    }
})

test('POST /set-setting serializes concurrent requests without clobbering changes', async () => {
    const { vault } = await makeSampleVault()
    // Seed settings with multiple keys
    await writeNote(
        vault,
        '.settings',
        'appearance:\n  theme: ink\n  uiFont: Monaspace Radon\ngraph:\n  graphLabelHubCount: 5\n',
    )
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Fire 3 concurrent POST /set-setting requests that each modify a different key
        const requests = [
            ownerFetch(`${base}/set-setting`, {
                method: 'POST',
                headers: ownerJsonHeaders(vault),
                body: JSON.stringify({
                    path: ['appearance', 'theme'],
                    value: 'cathode',
                }),
            }),
            ownerFetch(`${base}/set-setting`, {
                method: 'POST',
                headers: ownerJsonHeaders(vault),
                body: JSON.stringify({
                    path: ['appearance', 'uiFont'],
                    value: 'Monaspace Neon',
                }),
            }),
            ownerFetch(`${base}/set-setting`, {
                method: 'POST',
                headers: ownerJsonHeaders(vault),
                body: JSON.stringify({
                    path: ['graph', 'graphLabelHubCount'],
                    value: 20,
                }),
            }),
        ]

        const responses = await Promise.all(requests)
        expect(responses.every(r => r.status === 200)).toBe(true)

        // Verify all three changes were persisted (none clobbered)
        const settings = await (await ownerFetch(`${base}/settings`)).json()
        expect(settings.appearance.theme).toBe('cathode')
        expect(settings.appearance.uiFont).toBe('Monaspace Neon')
        expect(settings.graph.graphLabelHubCount).toBe(20)
    } finally {
        server.stop(true)
    }
})

test('daemon routes: status + devices read shared state, owner round-trips', async () => {
    const { vault, memory } = await makeSampleVault()
    // Point the daemon home at a tmp dir with fake state so the routes are deterministic.
    const home = tempDir('claude-bot-')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(home, 'device-id'), 'dev-a')
    writeFileSync(
        join(home, 'devices.json'),
        JSON.stringify({
            'dev-a': {
                label: 'laptop',
                lastSeenISO: '2026-06-01T00:00:00.000Z',
            },
            'dev-b': {
                label: 'desktop',
                lastSeenISO: '2026-06-02T00:00:00.000Z',
            },
        }),
    )
    const prev = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = home

    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const status = await (await ownerFetch(`${base}/daemon/status`)).json()
        expect(status.running).toBe(false) // no daemon.pid written
        expect(status.thisDeviceId).toBe('dev-a')
        expect(status.owner).toBeNull() // unclaimed

        const devices = await (await ownerFetch(`${base}/daemon/devices`)).json()
        expect(devices.ownerDeviceId).toBeNull()
        expect(devices.devices.map((d: any) => d.deviceId).sort()).toEqual([
            'dev-a',
            'dev-b',
        ])

        // Claim dev-b as owner; the response + a follow-up read both reflect it.
        const claimed = await (
            await ownerFetch(`${base}/daemon/owner`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ deviceId: 'dev-b' }),
            })
        ).json()
        expect(claimed.ownerDeviceId).toBe('dev-b')
        expect(claimed.ownerLabel).toBe('desktop')
        expect(Object.keys(claimed).sort()).toEqual([
            'ownerDeviceId',
            'ownerLabel',
            'updatedAt',
        ])

        const after = await (await ownerFetch(`${base}/daemon/status`)).json()
        expect(after.owner.ownerDeviceId).toBe('dev-b')

        // An unknown device is rejected with a 400.
        const bad = await ownerFetch(`${base}/daemon/owner`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: 'nope' }),
        })
        expect(bad.status).toBe(400)
    } finally {
        server.stop(true)
        if (prev === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = prev
    }
})

// All five /daemon/* cron/process writes are owner-gated (CORS is `*`, and the daemon itself
// never calls these — it acts through the headless CLI). Per route: no token -> 403; token +
// a missing required field -> 400 (proves the gate isn't standing in for validation); token +
// a valid body -> 200 with the documented shape; an unknown name -> 404. (There is no create
// route — the daemon creates crons/services in chat through the CLI.) The 403 assertions are the ones that would silently pass if the gate line
// were ever deleted from one route but not another, since every OTHER assertion here exercises
// validation/lookup code that has nothing to do with the owner channel.
test('daemon cron/process writes: owner-gated, validate, round-trip, 404 unknown', async () => {
    const { vault } = await makeSampleVault()
    await writeNote(
        vault,
        '.daemon/crons/existing-cron.md',
        '---\nname: existing-cron\nschedule: 0 9 * * *\nenabled: false\n---\n\nbody\n',
    )
    await writeNote(
        vault,
        '.daemon/processes/existing-process.md',
        '---\nname: existing-process\ncommand: echo\nenabled: false\n---\n\nbody\n',
    )
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = readRunRecords().find(r => r.vault === vault)?.token
        expect(token).toBeTruthy()
        const post = (path: string, body: unknown, withToken = false) =>
            (withToken ? ownerFetch : agentFetch)(`${base}${path}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(withToken ? { 'X-Bismuth-Token': token! } : {}),
                },
                body: JSON.stringify(body),
            })

        // ---- /daemon/cron/toggle ----
        expect(
            (
                await post('/daemon/cron/toggle', {
                    name: 'existing-cron',
                    enabled: true,
                })
            ).status,
        ).toBe(403)
        expect(
            (await post('/daemon/cron/toggle', { enabled: true }, true)).status,
        ).toBe(400)
        const cronToggleOk = await post(
            '/daemon/cron/toggle',
            { name: 'existing-cron', enabled: true },
            true,
        )
        expect(cronToggleOk.status).toBe(200)
        expect(await cronToggleOk.json()).toEqual({ ok: true })
        expect(
            (
                await post(
                    '/daemon/cron/toggle',
                    { name: 'no-such-cron', enabled: true },
                    true,
                )
            ).status,
        ).toBe(404)

        // ---- /daemon/cron/run ----
        expect(
            (await post('/daemon/cron/run', { name: 'existing-cron' })).status,
        ).toBe(403)
        expect((await post('/daemon/cron/run', {}, true)).status).toBe(400)
        const cronRunOk = await post(
            '/daemon/cron/run',
            { name: 'existing-cron' },
            true,
        )
        expect(cronRunOk.status).toBe(200)
        expect(await cronRunOk.json()).toEqual({ ok: true })
        expect(
            (
                await post(
                    '/daemon/cron/run',
                    { name: 'no-such-cron' },
                    true,
                )
            ).status,
        ).toBe(404)

        // ---- /daemon/process/toggle ----
        expect(
            (
                await post('/daemon/process/toggle', {
                    name: 'existing-process',
                    enabled: true,
                })
            ).status,
        ).toBe(403)
        expect(
            (
                await post(
                    '/daemon/process/toggle',
                    { name: 'existing-process' },
                    true,
                )
            ).status,
        ).toBe(400)
        const processToggleOk = await post(
            '/daemon/process/toggle',
            { name: 'existing-process', enabled: true },
            true,
        )
        expect(processToggleOk.status).toBe(200)
        expect(await processToggleOk.json()).toEqual({ ok: true })
        expect(
            (
                await post(
                    '/daemon/process/toggle',
                    { name: 'no-such-process', enabled: true },
                    true,
                )
            ).status,
        ).toBe(404)

        // ---- /daemon/cron/delete ---- (gate pre-existing; covered here for completeness)
        expect(
            (await post('/daemon/cron/delete', { name: 'existing-cron' }))
                .status,
        ).toBe(403)
        expect((await post('/daemon/cron/delete', {}, true)).status).toBe(400)
        expect(
            (
                await post(
                    '/daemon/cron/delete',
                    { name: 'no-such-cron' },
                    true,
                )
            ).status,
        ).toBe(404)
        const cronDeleteOk = await post(
            '/daemon/cron/delete',
            { name: 'existing-cron' },
            true,
        )
        expect(cronDeleteOk.status).toBe(200)
        expect(await cronDeleteOk.json()).toEqual({ ok: true })

        // ---- /daemon/process/delete ---- (gate pre-existing; covered here for completeness)
        expect(
            (
                await post('/daemon/process/delete', {
                    name: 'existing-process',
                })
            ).status,
        ).toBe(403)
        expect(
            (await post('/daemon/process/delete', {}, true)).status,
        ).toBe(400)
        expect(
            (
                await post(
                    '/daemon/process/delete',
                    { name: 'no-such-process' },
                    true,
                )
            ).status,
        ).toBe(404)
        const processDeleteOk = await post(
            '/daemon/process/delete',
            { name: 'existing-process' },
            true,
        )
        expect(processDeleteOk.status).toBe(200)
        expect(await processDeleteOk.json()).toEqual({ ok: true })
    } finally {
        server.stop(true)
    }
})

test('GET /daemon/install returns a never-throwing install status', async () => {
    // installStatus() degrades to a safe default whenever it can't talk to the
    // claude-bot installer entrypoint, so the route always answers with a valid
    // { installed, running } object (never 500) regardless of host state.
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/daemon/install`)
        expect(res.ok).toBe(true)
        const status = await res.json()
        expect(typeof status.installed).toBe('boolean')
        expect(typeof status.running).toBe('boolean')
    } finally {
        server.stop(true)
    }
})

test('POST /daemon/setup is a read-table system action (no vault mutation)', async () => {
    // Setup registers the bundled daemon service. Depending on whether the daemon binary is
    // installed at ~/.bismuth/bin in this environment, it returns a { ok, binPath, error? }
    // result (200) — but it must NOT 404 and must NOT bump the vault version (it is NOT a
    // mutatingHandler route).
    // The version also moves on its own at boot: the watcher can be handed the sample vault's own
    // writes late, and a fresh vault's first graph is served rough and bumps the version when its
    // full layout settles. Both are let through before the baseline is read.
    const { vault, memory } = await makeSampleVault()
    await waitForFsQuiet(vault)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await until(
            async () => (await (await ownerFetch(`${base}/graph`)).json()).layoutPending,
            pending => !pending,
        )
        const v0 = (await (await ownerFetch(`${base}/version`)).json()).version
        const res = await ownerFetch(`${base}/daemon/setup`, { method: 'POST' })
        expect(res.status).not.toBe(404)
        if (res.ok) {
            const result = await res.json()
            expect(typeof result.ok).toBe('boolean')
            expect(typeof result.binPath).toBe('string')
        }
        // Not a mutation: the vault version must be unchanged.
        const v1 = (await (await ownerFetch(`${base}/version`)).json()).version
        expect(v1).toBe(v0)
    } finally {
        server.stop(true)
    }
}, 40000)

test('POST /tasks/toggle sinks the completed task to the bottom of its block', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'todo.md',
        ['- [ ] a', '- [ ] b', '- [ ] c'].join('\n'),
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Complete the middle task (line 1) — it should drop below the still-open ones.
        await ownerFetch(`${base}/tasks/toggle`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: 'todo.md', line: 1 }),
        })
        const after = await readNote(vault, 'todo.md')
        expect(after.split('\n')).toEqual([
            '- [ ] a',
            '- [ ] c',
            '- [x] b [done ' +
                after.match(/\[done (\d{4}-\d{2}-\d{2})\]/)![1] +
                ']',
        ])
    } finally {
        server.stop(true)
    }
})

test('POST /tasks/toggle preserves CRLF line endings', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'todo.md',
        ['- [ ] a', '- [ ] b', '- [ ] c'].join('\r\n'),
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/tasks/toggle`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: 'todo.md', line: 0 }),
        })
        const after = await readNote(vault, 'todo.md')
        // CRLF round-trips (no \n-only joins) and the toggled line is clean (no stray \r).
        expect(after).not.toMatch(/(?<!\r)\n/)
        expect(after).toMatch(/- \[x\] a \[done \d{4}-\d{2}-\d{2}\]/)
    } finally {
        server.stop(true)
    }
})

test('POST /tasks/toggle rejects a control-character status and leaves the file untouched', async () => {
    const { vault, memory } = await makeSampleVault()
    const before = ['- [ ] a', '- [ ] b', '- [ ] c'].join('\n')
    await writeNote(vault, 'todo.md', before)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/tasks/toggle`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: 'todo.md', line: 1, status: '\n' }),
        })
        expect(res.status).toBe(400)
        const after = await readNote(vault, 'todo.md')
        expect(after).toBe(before)
    } finally {
        server.stop(true)
    }
})

test('POST /tasks/reschedule rewrites the named date field in bracket form', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'todo.md',
        ['- [ ] a', '- [ ] b [scheduled 2026-09-01]', '- [ ] c'].join('\n'),
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/tasks/reschedule`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                path: 'todo.md',
                line: 1,
                field: 'scheduled',
                date: '2026-09-20',
            }),
        })
        expect(res.status).toBe(200)
        const after = await readNote(vault, 'todo.md')
        expect(after.split('\n')).toEqual([
            '- [ ] a',
            '- [ ] b [scheduled 2026-09-20]',
            '- [ ] c',
        ])
    } finally {
        server.stop(true)
    }
})

// setTaskLineDate strips the BRACKET field it replaces and nothing else — the emoji spelling
// has no reader any more, so it cannot tell a stale date from any other description text.
// A line migration has not reached yet therefore ends up carrying both.
test('POST /tasks/reschedule leaves a stale emoji date beside the new bracket field', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(vault, 'todo.md', '- [ ] pay rent 📅 2026-09-01')
    // createServer now kicks off the boot-time task-syntax migration, which would convert this
    // fixture out from under the test. The opt-out is read synchronously inside createServer
    // (runTaskMigration checks it before its first await), so setting it around that one call
    // is enough — in a try/finally so a throwing createServer cannot leak it to every later test.
    let server: ReturnType<typeof createServer>
    process.env.BISMUTH_NO_TASK_MIGRATE = '1'
    try {
        server = createServer({ vault, memory, port: 0 })
    } finally {
        delete process.env.BISMUTH_NO_TASK_MIGRATE
    }
    const base = `http://localhost:${server.port}`
    try {
        await ownerFetch(`${base}/tasks/reschedule`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                path: 'todo.md',
                line: 0,
                field: 'due',
                date: '2026-09-05',
            }),
        })
        const after = await readNote(vault, 'todo.md')
        expect(after).toBe('- [ ] pay rent 📅 2026-09-01 [due 2026-09-05]')
    } finally {
        server.stop(true)
    }
})

// The boot-time task-syntax migration (core/src/taskMigrateRun.ts) is fire-and-forget, so the
// route is the only way the app learns what it did. `ran: null` is the "still walking the
// vault" answer — converge on the finished report rather than sleeping a guessed interval.
test('GET /tasks/migration reports what the boot-time migration converted', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(vault, 'todo.md', '- [ ] pay rent 📅 2026-09-01\n')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const report = await until(
            async () =>
                (await (await ownerFetch(`${base}/tasks/migration`)).json()) as {
                    ran: boolean | null
                    blocked?: boolean
                    changed?: number
                    files?: Array<{ file: string; changed: number }>
                    snapshot?: boolean
                },
            r => r.ran !== null,
            10_000,
        )
        expect(report.ran).toBe(true)
        expect(report.blocked).toBe(false)
        expect(report.changed).toBe(1)
        expect(report.files).toEqual([{ file: 'todo.md', changed: 1 }])
        expect(report.snapshot).toBe(true)
        expect(await readNote(vault, 'todo.md')).toBe(
            '- [ ] pay rent [due 2026-09-01]\n',
        )
    } finally {
        server.stop(true)
    }
}, 20000) // until()'s own timeout (10000) must fire before Bun's per-test one does

// The report carries a note's PATH and, for a flagged line, its actual text — so it is a content
// read and gets the same deny filtering as every other one. Migration itself is not
// visibility-gated: a hidden note is still converted (it would otherwise silently lose its
// dates), the deny list only decides who is told about it.
test('GET /tasks/migration hides a deny-listed note from a non-owner', async () => {
    const { vault, memory } = await makeSampleVault()
    const prevRunDir = process.env.BISMUTH_RUN_DIR
    process.env.BISMUTH_RUN_DIR = tempDir('bismuth-migrate-run-')
    await writeNote(vault, 'todo.md', '- [ ] pay rent 📅 2026-09-01\n')
    await Bun.write(
        join(vault, 'secret.md'),
        '---\nvisibility: hidden\n---\n- [ ] taxes 📅 2026-02-30\n',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = readRunRecords().find(r => r.vault === vault)?.token
        expect(token).toBeTruthy()
        const owner = await until(
            async () =>
                (await (
                    await ownerFetch(`${base}/tasks/migration`, {
                        headers: { 'X-Bismuth-Token': token! },
                    })
                ).json()) as {
                    ran: boolean | null
                    changed?: number
                    files?: Array<{ file: string; changed: number }>
                    flagged?: unknown[]
                },
            r => r.ran !== null,
            10_000,
        )
        expect(owner.ran).toBe(true)
        expect(owner.files?.map(f => f.file).sort()).toEqual([
            'secret.md',
            'todo.md',
        ])
        expect(owner.changed).toBe(2)
        expect(owner.flagged).toHaveLength(1)

        const anon = await (await agentFetch(`${base}/tasks/migration`)).json()
        expect(anon.files).toEqual([{ file: 'todo.md', changed: 1 }])
        expect(anon.flagged).toEqual([])
        expect(anon.skipped).toEqual([])
        // `changed` is re-summed from the filtered files: leaving the total whole would tell an
        // unauthorised caller exactly how many converted lines live in a note it cannot see.
        expect(anon.changed).toBe(1)
        // …and the hidden note was still migrated on disk, filtering or not.
        expect(await readNote(vault, 'secret.md')).toContain('[due 2026-02-30]')
    } finally {
        server.stop(true)
        // Restored, not deleted: every later core in this file must stay off ~/.bismuth/run.
        if (prevRunDir === undefined) delete process.env.BISMUTH_RUN_DIR
        else process.env.BISMUTH_RUN_DIR = prevRunDir
    }
}, 20000) // until()'s own timeout (10000) must fire before Bun's per-test one does

test('POST /tasks/reschedule rejects a line out of range', async () => {
    const { vault, memory } = await makeSampleVault()
    const before = '- [ ] a'
    await writeNote(vault, 'todo.md', before)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/tasks/reschedule`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                path: 'todo.md',
                line: 9,
                field: 'due',
                date: '2026-09-05',
            }),
        })
        expect(res.status).toBe(400)
        expect(await readNote(vault, 'todo.md')).toBe(before)
    } finally {
        server.stop(true)
    }
})

test('POST /tasks/archive removes resolved tasks from a single note', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(
        vault,
        'todo.md',
        ['- [ ] keep', '- [x] done', '- [-] cancelled'].join('\n'),
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const reply = await ownerFetch(`${base}/tasks/archive`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: 'todo.md' }),
        })
        const said = await reply.text()
        expect(reply.status, said).toBe(200) // a refusal says why the snapshot was not enough
        const res = JSON.parse(said)
        expect(res).toEqual({ removed: 2, files: 1 })
        expect(await readNote(vault, 'todo.md')).toBe('- [ ] keep')
    } finally {
        server.stop(true)
    }
})

test('POST /tasks/archive with no path sweeps the whole vault', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(vault, 'one.md', ['- [ ] keep', '- [x] done'].join('\n'))
    await writeNote(vault, 'two.md', ['- [-] gone', '- [/] doing'].join('\n'))
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const reply = await ownerFetch(`${base}/tasks/archive`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
        })
        const said = await reply.text()
        expect(reply.status, said).toBe(200) // a refusal says why the snapshot was not enough
        const res = JSON.parse(said)
        expect(res.removed).toBe(2)
        expect(res.files).toBe(2)
        expect(await readNote(vault, 'one.md')).toBe('- [ ] keep')
        expect(await readNote(vault, 'two.md')).toBe('- [/] doing')
    } finally {
        server.stop(true)
    }
})

// --- POST /search-prompt (AI prompt-search fallback) ----------------------------------------
// The route is exercised with the model boundary stubbed via searchPromptDeps — no live `claude`
// turn is ever spawned. The default deps are restored in finally so other tests are unaffected.

test("POST /search-prompt returns 400 when Claude Code isn't installed", async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const realWhich = searchPromptDeps.whichClaude
    searchPromptDeps.whichClaude = () => null // simulate no `claude` on PATH
    try {
        const res = await ownerFetch(`${base}/search-prompt`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                query: 'where did I write about the essay',
            }),
        })
        expect(res.status).toBe(400)
        expect(await res.text()).toContain('Claude Code installed')
    } finally {
        searchPromptDeps.whichClaude = realWhich
        server.stop(true)
    }
})

test('POST /search-prompt maps a stubbed model result to a byte-exact snippet', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const realWhich = searchPromptDeps.whichClaude
    const realRun = searchPromptDeps.runModel
    searchPromptDeps.whichClaude = () => '/fake/claude' // non-null so promptSearch proceeds to the model
    // Stub the model: pick the essay note (a real candidate for the NL query) with a verbatim quote.
    searchPromptDeps.runModel = async () => ({
        structured: {
            results: [
                {
                    path: 'essay.md',
                    quote: 'Religion and historical materialism.',
                    reason: "It is about the essay's subject.",
                },
            ],
        },
        resultText: undefined,
    })
    try {
        const res = await ownerFetch(`${base}/search-prompt`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                query: 'what did I write about religion and materialism',
            }),
        })
        expect(res.status).toBe(200)
        const results = (await res.json()) as {
            path: string
            snippets: { before: string; match: string; after: string }[]
            reason?: string
        }[]
        expect(results.length).toBe(1)
        expect(results[0].path).toBe('essay.md')
        expect(results[0].reason).toBe("It is about the essay's subject.")
        const snip = results[0].snippets[0]
        expect(snip.match).toBe('Religion and historical materialism.')
        // Byte-exact: before+match+after reconstructs the real source line verbatim.
        const body = await readNote(vault, 'essay.md')
        const line =
            body.split('\n')[
                /* 1-based line */ (
                    results[0].snippets[0] as unknown as { line: number }
                ).line - 1
            ]
        expect(snip.before + snip.match + snip.after).toBe(line)
    } finally {
        searchPromptDeps.whichClaude = realWhich
        searchPromptDeps.runModel = realRun
        server.stop(true)
    }
})

test('POST /search-prompt rejects a hallucinated path (not in the candidate set)', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const realWhich = searchPromptDeps.whichClaude
    const realRun = searchPromptDeps.runModel
    searchPromptDeps.whichClaude = () => '/fake/claude'
    // The model invents a path that isn't a candidate; the backend must drop it.
    searchPromptDeps.runModel = async () => ({
        structured: {
            results: [
                {
                    path: 'does-not-exist.md',
                    quote: 'whatever',
                    reason: 'nope',
                },
            ],
        },
        resultText: undefined,
    })
    try {
        const res = await ownerFetch(`${base}/search-prompt`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: 'essay religion materialism' }),
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual([])
    } finally {
        searchPromptDeps.whichClaude = realWhich
        searchPromptDeps.runModel = realRun
        server.stop(true)
    }
})

test('app control: /ui/windows lists a connected window; /ui/command relays through the WS', async () => {
    resetUiControl()
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // No window connected yet.
        expect(await (await ownerFetch(`${base}/ui/windows`)).json()).toEqual([])
        const noWin = await ownerFetch(`${base}/ui/command`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'list-tabs' }),
        })
        expect(noWin.status).toBe(404) // "no Bismuth window is open"

        // Connect a fake window over the control WS + answer its list-tabs command.
        const snapshot = {
            activeTabId: 't1',
            tabs: [
                {
                    tabId: 't1',
                    label: 'Note',
                    active: true,
                    leaves: [
                        {
                            leafId: 'l1',
                            content: 'a.md',
                            label: 'a',
                            active: true,
                        },
                    ],
                },
            ],
        }
        const ws = new WebSocket(ownerSocketUrl(`ws://localhost:${server.port}/ui?w=w1`))
        await new Promise<void>((res, rej) => {
            ws.onopen = () => res()
            ws.onerror = () => rej(new Error('ws error'))
        })
        ws.onmessage = e => {
            const msg = JSON.parse(e.data as string)
            if (msg.type === 'command')
                ws.send(
                    JSON.stringify({
                        type: 'reply',
                        reqId: msg.reqId,
                        ok: true,
                        result: snapshot,
                    }),
                )
        }
        ws.send(JSON.stringify({ type: 'tabs', snapshot }))
        // Poll rather than sleeping a guessed 60ms: the heartbeat lands when the socket's own
        // scheduler says so, and the condition waited for — the window appearing in the
        // registry — is exactly what the assertions below read.
        const windows = await until(
            async () =>
                (await (await ownerFetch(`${base}/ui/windows`)).json()) as unknown[],
            w => w.length === 1,
        )
        expect(windows).toHaveLength(1)
        expect(windows[0]).toMatchObject({
            id: 'w1',
            activeTabId: 't1',
            tabCount: 1,
        })

        // list-tabs round-trips through the socket.
        const reply = await (
            await ownerFetch(`${base}/ui/command`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'list-tabs' }),
            })
        ).json()
        expect(reply.ok).toBe(true)
        expect(reply.result).toEqual(snapshot)

        ws.close()
    } finally {
        server.stop(true)
        resetUiControl()
    }
}, 20000) // until()'s own timeout (15000) must fire before Bun's per-test one does

test('app control: run-command blocklist + open-tab chat exclusion are enforced server-side (403)', async () => {
    resetUiControl()
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const blocked = await ownerFetch(`${base}/ui/command`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                action: 'run-command',
                args: { id: 'new-chat' },
            }),
        })
        expect(blocked.status).toBe(403)

        const chat = await ownerFetch(`${base}/ui/command`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                action: 'open-tab',
                args: { content: '::chat:x' },
            }),
        })
        expect(chat.status).toBe(403)

        const splitChat = await ownerFetch(`${base}/ui/command`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                action: 'split-pane',
                args: { content: '::chat:x', side: 'right' },
            }),
        })
        expect(splitChat.status).toBe(403)
    } finally {
        server.stop(true)
        resetUiControl()
    }
})

test('app control: open-tab resolves the path against the vault and refuses a missing file (404)', async () => {
    resetUiControl()
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const received: unknown[] = []
    const ws = new WebSocket(ownerSocketUrl(`ws://localhost:${server.port}/ui?w=w1`))
    try {
        await new Promise<void>((res, rej) => {
            ws.onopen = () => res()
            ws.onerror = () => rej(new Error('ws error'))
        })
        ws.onmessage = e => {
            const msg = JSON.parse(e.data as string)
            if (msg.type !== 'command') return
            received.push(msg.args)
            ws.send(
                JSON.stringify({
                    type: 'reply',
                    reqId: msg.reqId,
                    ok: true,
                    result: { opened: msg.args.content },
                }),
            )
        }
        ws.send(
            JSON.stringify({
                type: 'tabs',
                snapshot: { activeTabId: null, tabs: [] },
            }),
        )
        await until(
            async () =>
                (await (await ownerFetch(`${base}/ui/windows`)).json()) as unknown[],
            w => w.length === 1,
        )
        const openTab = (content: string) =>
            ownerFetch(`${base}/ui/command`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'open-tab', args: { content } }),
            })

        // An absolute path inside the vault reaches the window vault-relative.
        const abs = await openTab(join(vault, 'essay.md'))
        expect(abs.status).toBe(200)
        expect(await abs.json()).toEqual({
            ok: true,
            result: { opened: 'essay.md' },
        })

        // A path naming no file never reaches the window.
        const missing = await openTab('essay.md#page=3')
        expect(missing.status).toBe(404)
        expect(await missing.text()).toContain('no file')
        expect(received).toHaveLength(1)

        // split-pane resolves and refuses its content the same way.
        const split = (content: string) =>
            ownerFetch(`${base}/ui/command`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    action: 'split-pane',
                    args: { content, side: 'down', size: 0.3 },
                }),
            })
        expect((await split(join(vault, 'essay.md'))).status).toBe(200)
        expect(received[1]).toEqual({
            content: 'essay.md',
            side: 'down',
            size: 0.3,
        })
        expect((await split('nope.md')).status).toBe(404)
        expect(received).toHaveLength(2)
    } finally {
        ws.close()
        server.stop(true)
        resetUiControl()
    }
}, 20000)

test("app control: run-command refuses an id that isn't in the catalog at all (403)", async () => {
    resetUiControl()
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const res = await ownerFetch(`${base}/ui/command`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                action: 'run-command',
                args: { id: 'not-a-real-command' },
            }),
        })
        expect(res.status).toBe(403)
    } finally {
        server.stop(true)
        resetUiControl()
    }
})

test('POST /daemon/pages creates a validated page under .daemon/pages and lists it', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const created = await (
            await ownerFetch(`${base}/daemon/pages`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    slug: 'reply-drafts',
                    title: 'Reply drafts',
                    body: '## Draft\nhi',
                    actions: [
                        {
                            id: 'send',
                            label: 'Send',
                            kind: 'primary',
                            prompt: 'send it',
                        },
                    ],
                }),
            })
        ).json()
        expect(created).toMatchObject({
            path: '.daemon/pages/reply-drafts.md',
            slug: 'reply-drafts',
        })

        const raw = await readNote(vault, '.daemon/pages/reply-drafts.md')
        expect(raw).toContain('type: daemon-page')
        expect(raw).toContain('- id: send')

        const pages = await (await ownerFetch(`${base}/daemon/pages`)).json()
        expect(pages.some((p: any) => p.slug === 'reply-drafts')).toBe(true)

        // Duplicate slug is refused (409).
        const dup = await ownerFetch(`${base}/daemon/pages`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ slug: 'reply-drafts' }),
        })
        expect(dup.status).toBe(409)

        // A slug with a slash is rejected (400).
        const bad = await ownerFetch(`${base}/daemon/pages`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ slug: 'a/b' }),
        })
        expect(bad.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

test("GET /asset is channel-filtered: a hidden asset's BYTES are not readable without the owner token", async () => {
    // The owner-token pass deliberately left /asset unfiltered because its callers are native
    // <img src>/<embed> elements. But a hidden PDF or image is exactly the kind of note a user hides,
    // and the bytes are one `curl` away — the route returns file content like any other read route.
    const { vault, memory } = await makeSampleVault()
    await Bun.write(
        join(vault, 'Private', 'diagram.md'),
        '---\nvisibility: hidden\n---\nSENTINEL-ASSET\n',
    )
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // Tokenless = an agent. Defaults to the strictest channel and must be refused.
        const agent = await agentFetch(`${base}/asset?path=Private/diagram.md`)
        expect(agent.status).toBe(403)
        expect(await agent.text()).not.toContain('SENTINEL-ASSET')

        // A visible asset is still served tokenless — the gate must not break ordinary embeds.
        const ok = await agentFetch(`${base}/asset?path=essay.md`)
        expect(ok.status).toBe(200)
    } finally {
        server.stop(true)
    }
})

// The first-run intro names the daemon through this route, often before the daemon's first
// brain-start has seeded identity.md: owner-gated like the other /daemon/* writes, 400 on a
// blank name, and it creates the stock seed with the name when the file is absent.
test('POST /daemon/name: owner-gated, validates, writes identity.md, status reads it back', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = readRunRecords().find(r => r.vault === vault)?.token
        expect(token).toBeTruthy()
        const post = (body: unknown, withToken = true) =>
            (withToken ? ownerFetch : agentFetch)(`${base}/daemon/name`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(withToken ? { 'X-Bismuth-Token': token! } : {}),
                },
                body: JSON.stringify(body),
            })
        expect((await post({ name: 'ada' }, false)).status).toBe(403)
        expect((await post({ name: '  ' })).status).toBe(400)
        const res = await post({ name: ' ada ' })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ name: 'ada' })
        const status = await (await ownerFetch(`${base}/daemon/status`)).json()
        expect(status.name).toBe('ada')
    } finally {
        server.stop(true)
    }
})

/** Resolves once the boot task-migration scan has reported (`ran` stays null until it does). */
async function migrationSettled(base: string): Promise<void> {
    await until(
        async () => (await (await ownerFetch(`${base}/tasks/migration`)).json()).ran,
        ran => ran !== null,
    )
}

test('an edit through the API is parsed once, then served to /graph and the rows feed from the cache', async () => {
    // A note edited seconds ago is inside the cache's racy window and is never stored; a clock ten
    // seconds ahead makes every note storable so the count below is the cache's, not the window's.
    configureParsedNotes({ now: () => Date.now() + 10_000 })
    const { vault, memory } = await makeSampleVault()
    await initializeSettings(vault)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await migrationSettled(base)
        await ownerFetch(`${base}/graph`)
        await ownerFetch(`${base}/vault-data`)
        const before = parsedNoteStats()
        expect(before.entries).toBeGreaterThan(0)

        const put = await ownerFetch(`${base}/file`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path: 'essay.md',
                contents: '# Essay\n\nnow tagged #parsedonce\n',
            }),
        })
        expect(put.status).toBe(200)

        const graph = await (await ownerFetch(`${base}/graph`)).json()
        expect(graph.nodes.map((n: any) => n.id)).toContain('tag:parsedonce')
        const rows = await (await ownerFetch(`${base}/vault-data`)).json()
        const essay = rows.find((r: any) => r.file.path === 'essay.md')
        expect(essay.file.tags).toContain('parsedonce')

        const after = parsedNoteStats()
        expect(after.misses - before.misses).toBe(1) // essay.md, once, for classify + rows patch + graph
        expect(after.hits).toBeGreaterThan(before.hits)
    } finally {
        server.stop(true)
        configureParsedNotes()
    }
}, 20000)

test('structural edits with no SSE client build no graph; a later GET /graph is fresh', async () => {
    const { vault, memory } = await makeSampleVault()
    await initializeSettings(vault)
    const build = spyOn(engine, 'buildGraph')
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    const create = (path: string) =>
        ownerFetch(`${base}/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path, kind: 'file' }),
        })
    try {
        await ownerFetch(`${base}/graph`) // the boot build, shared with the boot warm-up
        const baseline = build.mock.calls.length
        for (const name of ['One.md', 'Two.md', 'Three.md']) await create(name)
        // An absence cannot be polled for: the warm-up would have started building in the same turn
        // as the invalidation, so a short settle is enough to see it had it been going to.
        await new Promise(r => setTimeout(r, 150))
        expect(build.mock.calls.length).toBe(baseline)

        const graph = await (await ownerFetch(`${base}/graph`)).json()
        expect(graph.nodes.map((n: any) => n.id)).toEqual(
            expect.arrayContaining(['One', 'Two', 'Three']),
        )
        expect(build.mock.calls.length).toBe(baseline + 1)
    } finally {
        build.mockRestore()
        server.stop(true)
    }
}, 20000)

test('POST /buttons/press + /buttons/states round-trip end-to-end', async () => {
    const { vault, memory } = await makeSampleVault()
    await writeNote(vault, '.settings', 'daemon:\n  enabled: true\n')
    const body = 'label: go\nprompt: do it'
    await writeNote(vault, 'btn.md', `# b\n\n\`\`\`button\n${body}\n\`\`\`\n`)
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = readRunRecords().find(r => r.vault === vault)?.token
        expect(token).toBeTruthy()
        const post = (path: string, payload: unknown, withToken = true) =>
            (withToken ? ownerFetch : agentFetch)(`${base}${path}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(withToken ? { 'X-Bismuth-Token': token! } : {}),
                },
                body: JSON.stringify(payload),
            })
        const req = { host: { kind: 'note', path: 'btn.md' }, body, index: 0 }
        const pressed = await (await post('/buttons/press', req)).json()
        expect(pressed.ok).toBe(true)
        expect(pressed.state.status).toBe('working')

        const states = await (
            await post('/buttons/states', { keys: [pressed.key, 'ffffffffffffffff'] })
        ).json()
        expect(Object.keys(states)).toEqual([pressed.key])

        const again = await (await post('/buttons/press', req)).json()
        expect(again).toMatchObject({ ok: false, reason: 'running' })

        expect((await post('/buttons/press', req, false)).status).toBe(403)
        expect(
            (await post('/buttons/states', { keys: [pressed.key] }, false))
                .status,
        ).toBe(403)
        expect((await post('/buttons/press', { body })).status).toBe(400)
        expect((await post('/buttons/states', { keys: 'x' })).status).toBe(400)
    } finally {
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)
