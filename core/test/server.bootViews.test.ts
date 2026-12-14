// core/test/server.bootViews.test.ts
//
// The boot view warm-up (end of createServer) computes the 2nd/3rd-brain view layouts once the first graph,
// tree and feeds are ready, and attaches them to the cached graph, so the first brain-mode switch is
// instant. It is speculative, so a graph invalidation cancels it while it runs. It used to share ONE
// AbortController for the life of the process: an invalidation landing BEFORE the warm-up even started
// (on a daemon-enabled vault, an early memory write) aborted that controller up front, and the warm-up
// then never ran at all, not even for the fresh graph the chain re-reads. It also ran ONCE: an edit landing
// during the pass aborted it for good, and one landing after it dropped the views from the rebuilt graph.
// Which of the three this test's create hit depended on how fast boot was (a cold layout worker in a
// single-file run vs a warm one after other server tests in the same process), so it failed at the 20 s
// deadline about half the time in a full `bun test core`. The warm-up now re-runs after every graph
// invalidation, so all three orderings end with views for the fresh graph.
//
// Gated with shouldRunSlowTests: it boots a real server and waits on the watcher and the layout worker.
import { test, expect } from 'bun:test'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { runLayoutJob } from '../src/layoutRunner'
import { reconcileSettings } from '../src/settings'
import { makeVault, tempDir, waitForFsQuiet } from './helpers'
import { shouldRunSlowTests } from './slowGate'
import { ownerFetch } from './support/ownerFetch'

const t = shouldRunSlowTests(process.env) ? test : test.skip

// Throwaway machine dirs for createServer's boot-time side effects, as in server.bootConfig.test.ts. The
// vault below enables the daemon, so boot runs migrateDaemonState: BISMUTH_DAEMON_DIR and an EMPTY legacy
// source keep it off the real ~/.bismuth/daemon and ~/.claude-bot (as server.test.ts does).
process.env.BISMUTH_DAEMON_DIR = tempDir('bismuth-bootviews-machine-')
process.env.BISMUTH_LEGACY_CLAUDE_BOT_DIR = join(
    tempDir('bismuth-bootviews-legacy-'),
    'no-claude-bot',
)
process.env.BISMUTH_RUN_DIR = tempDir('bismuth-bootviews-run-')
process.env.BISMUTH_GCAL_DIR = tempDir('bismuth-bootviews-gcal-')

type Graph = {
    nodes: { id: string }[]
    views?: {
        second?: { pos3d: Record<string, number[]> }
        third?: { pos3d: Record<string, number[]> }
    }
}

t(
    'a graph invalidation BEFORE the boot view warm-up starts does not stop it running for the fresh graph',
    async () => {
        // A daemon-enabled vault with a memory note, so the full graph differs from its 2nd-brain subgraph.
        // With notes only, the 2nd-brain subgraph IS the full graph: its layout is already cached, and
        // attachLayout attaches views with no warm-up at all, so the test could not see the warm-up.
        const vault = makeVault(
            {
                '.settings': 'daemon:\n  enabled: true\n',
                'a.md': '# a\n[[b]]',
                'b.md': '# b',
                '.daemon/memory/m.md': 'A memory about [[a]].\n',
            },
            'bismuth-bootviews-vault-',
        )
        // Pre-fill .settings and let the fixture's own writes drain, so nothing but the create below
        // invalidates the graph (a stray watcher echo would cancel the warm-up mid-flight, correctly).
        await reconcileSettings(vault)
        await waitForFsQuiet(vault)
        process.env.BISMUTH_NO_TASK_MIGRATE = '1'
        let server: ReturnType<typeof createServer>
        try {
            server = createServer({ vault, port: 0 })
        } finally {
            delete process.env.BISMUTH_NO_TASK_MIGRATE
        }
        const base = `http://localhost:${server.port}`
        // The warm-up builds nothing while no SSE client is connected, so an app window must be open.
        const events = await ownerFetch(`${base}/events`)
        const reader = events.body!.getReader()
        // Hold the one layout worker with a job that never ends on its own (no fixedIds, so no early
        // exit), queued now, ahead of the first graph build, which starts only after its async vault
        // walk. The warm-up waits on that build, so it cannot start until the hold is released. Without
        // this the test leaned on the worker's cold start: with the worker already warm from an earlier
        // file, the whole boot chain finished before /create landed.
        const hold = new AbortController()
        const held = runLayoutJob(
            {
                input: { nodes: [{ id: 'x' }, { id: 'y' }], edges: [] },
                refineTicks: Infinity,
            },
            hold.signal,
        ).catch(() => {})
        try {
            // Invalidate while the first graph build is still waiting on the layout worker — before the
            // warm-up, which starts only after that graph and the tree + feeds are built.
            const created = await ownerFetch(`${base}/create`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: 'c.md', kind: 'file' }),
            })
            expect(created.status).toBe(200)
            hold.abort()
            await held

            // Nothing here requests /graph/views, so view layouts that cover `c` can only come from the
            // boot warm-up having run on the post-invalidation graph.
            let g: Graph | undefined
            const deadline = Date.now() + 20_000
            while (Date.now() < deadline) {
                g = (await (await ownerFetch(`${base}/graph`)).json()) as Graph
                if (g.views?.second?.pos3d['c']) break
                await Bun.sleep(100)
            }
            expect(g?.nodes.map(n => n.id)).toContain('mem:m')
            expect(g?.nodes.map(n => n.id)).toContain('c')
            expect(g?.views?.second?.pos3d['c']).toBeDefined()
            expect(g?.views?.third?.pos3d['mem:m']).toBeDefined()
        } finally {
            hold.abort()
            await reader.cancel().catch(() => {})
            server.stop(true)
        }
    },
    30_000, // outlasts the 20 s poll, so a failure reports the assertion rather than the test timeout
)

t(
    'a structural edit AFTER the views are warm re-warms them for the rebuilt graph',
    async () => {
        const vault = makeVault(
            {
                '.settings': 'daemon:\n  enabled: true\n',
                'a.md': '# a\n[[b]]',
                'b.md': '# b',
                '.daemon/memory/m.md': 'A memory about [[a]].\n',
            },
            'bismuth-bootviews-rewarm-',
        )
        await reconcileSettings(vault)
        await waitForFsQuiet(vault)
        process.env.BISMUTH_NO_TASK_MIGRATE = '1'
        let server: ReturnType<typeof createServer>
        try {
            server = createServer({ vault, port: 0 })
        } finally {
            delete process.env.BISMUTH_NO_TASK_MIGRATE
        }
        const base = `http://localhost:${server.port}`
        // The warm-up builds nothing while no SSE client is connected, so an app window must be open.
        const events = await ownerFetch(`${base}/events`)
        const reader = events.body!.getReader()
        const viewsCover = async (id: string): Promise<Graph | undefined> => {
            let g: Graph | undefined
            const deadline = Date.now() + 20_000
            while (Date.now() < deadline) {
                g = (await (await ownerFetch(`${base}/graph`)).json()) as Graph
                if (g.views?.second?.pos3d[id]) return g
                await Bun.sleep(100)
            }
            return g
        }
        try {
            // The boot pass finishes first, with nothing else going on.
            expect((await viewsCover('b'))?.views?.second?.pos3d['b']).toBeDefined()

            // Only then a structural edit: the rebuilt graph starts without views, and nothing here asks
            // for /graph/views, so views covering `d` can only come from the warm-up running again.
            const created = await ownerFetch(`${base}/create`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: 'd.md', kind: 'file' }),
            })
            expect(created.status).toBe(200)
            const g = await viewsCover('d')
            expect(g?.nodes.map(n => n.id)).toContain('d')
            expect(g?.views?.second?.pos3d['d']).toBeDefined()
            expect(g?.views?.third?.pos3d['mem:m']).toBeDefined()
        } finally {
            await reader.cancel().catch(() => {})
            server.stop(true)
        }
    },
    50_000, // outlasts both 20 s polls, so a failure reports the assertion rather than the test timeout
)
