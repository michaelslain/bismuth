// bench/basesPerfBench.ts — timing harness for the bases/tasks perf plan
// (.claude/plans/2026-09-17-bases-perf.md). Calls straight into @bismuth/core's exports
// (no HTTP server — isolates exactly the functions under test) against a synthetic vault
// from basesPerfVault.ts. Every task in the plan runs `bun run bench:bases-perf` before
// and after its own change and diffs the printed table — the labels below are the
// contract those before/after comparisons rely on, so change them deliberately.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildTaskRows, patchTaskRows } from '../core/src/bases/tasksData'
import { resolveBaseRows } from '../core/src/bases/source'
import { runView } from '../core/src/bases/query'
import { parseBaseFile } from '../core/src/bases/parse'
import { createAsyncCache } from '../core/src/asyncCache'
import type { Row } from '../core/src/bases/types'
import { buildPerfVault } from './basesPerfVault'
import type { PerfVault } from './basesPerfVault'

export interface PerfResult {
    label: string
    ms: number
}

const VIEW_LOOP_COUNT = 20
const COMPOSED_LOOP_COUNT = 20

export async function runBasesPerfBench(
    vault: PerfVault,
): Promise<PerfResult[]> {
    const results: PerfResult[] = []

    // 1. buildTaskRows cold — the full-vault scan finding 1 exists to avoid repeating.
    const coldStart = performance.now()
    await buildTaskRows(vault.root)
    results.push({
        label: 'buildTaskRows (cold, full vault scan)',
        ms: performance.now() - coldStart,
    })

    // 2. The same rebuild again, simulating "one note edited": a fresh full buildTaskRows
    //    call (today's only path — nothing caches this yet, hence finding 1).
    const rebuildStart = performance.now()
    const rebuiltRows = await buildTaskRows(vault.root)
    results.push({
        label: 'buildTaskRows (full rebuild, simulating one note edited)',
        ms: performance.now() - rebuildStart,
    })

    // 2b. Patching a cache pre-seeded with the full row set for ONE changed path.
    const cache = createAsyncCache<Row[]>(async () => rebuiltRows)
    await cache.get()
    const changedPath = rebuiltRows[0]?.file.path
    if (changedPath) {
        const patchStart = performance.now()
        await patchTaskRows(vault.root, [changedPath], cache)
        results.push({
            label: 'patchTaskRows (one changed path against a pre-seeded cache)',
            ms: performance.now() - patchStart,
        })
    }

    // 3. runView against the calendar base's parsed config, looped 20x against the SAME
    //    resolved rows — exercises per-call overhead (filter/formula/sort evaluation),
    //    not the one-time cost of resolving the rows themselves.
    const calendarText = await readFile(
        join(vault.root, vault.calendarBasePath),
        'utf8',
    )
    const { config: calendarConfig } = parseBaseFile(calendarText, {
        name: vault.calendarBasePath.replace(/\.md$/, ''),
        path: vault.calendarBasePath,
    })
    const calendarRows = await resolveBaseRows(vault.calendarBasePath, {
        root: vault.root,
    })
    const viewStart = performance.now()
    for (let i = 0; i < VIEW_LOOP_COUNT; i++) {
        runView(calendarConfig, calendarRows)
    }
    results.push({
        label: `runView x${VIEW_LOOP_COUNT} (calendar base, same resolved rows)`,
        ms: performance.now() - viewStart,
    })

    // 4b. The same composed-base resolution, but with vaultRows/vaultTasks providers —
    // the shape core/src/server.ts ALWAYS uses (POST /rows always passes rowsCache/tasksCache
    // as providers). Without this row, the bench can't validate the plan's stated trigger for
    // a follow-up /bust (whether runView ever becomes the dominant cost at realistic scale),
    // because the unprovided-providers row above is dominated by a full uncached vault scan
    // that production never pays more than once.
    let cachedTasks: Promise<Row[]> | undefined
    const serverShapedCtx = {
        root: vault.root,
        vaultTasks: () => (cachedTasks ??= buildTaskRows(vault.root)),
    }
    await serverShapedCtx.vaultTasks() // warm it once, like the server's cache would be
    const composedServerShapedStart = performance.now()
    for (let i = 0; i < COMPOSED_LOOP_COUNT; i++) {
        await resolveBaseRows(vault.composedBasePath, serverShapedCtx)
    }
    results.push({
        label: `resolveBaseRows x${COMPOSED_LOOP_COUNT} (composed base, server-shaped ctx with cached providers)`,
        ms: performance.now() - composedServerShapedStart,
    })

    // 4. resolveBaseRows against the composed base, looped 20x — each call re-resolves
    //    (including its own source composition), exercising finding 4.
    const composedStart = performance.now()
    for (let i = 0; i < COMPOSED_LOOP_COUNT; i++) {
        await resolveBaseRows(vault.composedBasePath, { root: vault.root })
    }
    results.push({
        label: `resolveBaseRows x${COMPOSED_LOOP_COUNT} (composed base)`,
        ms: performance.now() - composedStart,
    })

    return results
}

const LOOP_LABEL_RE = /x(\d+)\s/

function printResults(results: PerfResult[]): void {
    const rows = results.map(r => {
        const m = r.label.match(LOOP_LABEL_RE)
        const count = m ? Number(m[1]) : null
        return {
            label: r.label,
            ms: r.ms.toFixed(2),
            'ms/call': count ? (r.ms / count).toFixed(3) : '-',
        }
    })
    console.table(rows)
}

if (import.meta.main) {
    const vault = await buildPerfVault()
    try {
        const results = await runBasesPerfBench(vault)
        printResults(results)
    } finally {
        await vault.cleanup()
    }
}
