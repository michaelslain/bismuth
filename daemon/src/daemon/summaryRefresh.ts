// Keeps a vault's note summaries fresh: before each incremental run that looks at the vault, the
// daemon runs `bismuth summary build --if-built --fast --jobs 1`, which summarises the notes whose
// text changed, one turn at a time on the fast tier of the vault's chat provider. `--if-built` makes
// it a no-op for a vault whose summaries were never built, so nothing is spent on a vault that never
// asked for them. The CLI owns the feature; the daemon only schedules it. The same call then refreshes
// the vault's link fixes (linkFixRefresh.ts); a failure in either does not stop the other.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cliBin } from '../../../core/src/installedTools.ts'
import { refreshLinkFixes, type LinkFixRefreshDeps } from './linkFixRefresh'

const run = promisify(execFile)
const running = new Set<string>()
/** A refresh outliving this is killed; the next run picks up where it stopped (each turn is saved). */
const REFRESH_TIMEOUT_MS = 30 * 60_000

export const REFRESH_ARGS = ['summary', 'build', '--if-built', '--fast', '--jobs', '1', '--json']

export type SummaryRefreshDeps = {
    cli?: () => string | undefined
    exec?: (file: string, args: string[]) => Promise<{ stdout: string }>
    /** The link fixes refresh's own deps. Absent, it runs for real only when the summaries do (no
     *  injected `exec`), so a caller that fakes the summaries run never starts a real one. */
    linkFixes?: LinkFixRefreshDeps | null
}

/** Refresh one vault's summaries, then its link fixes; the summaries' output, or null when there is no
 *  CLI or a refresh for the vault is running. A summaries failure is thrown after the link fixes ran. */
export async function refreshSummaries(root: string, deps: SummaryRefreshDeps = {}): Promise<string | null> {
    let result: string | null = null
    let failure: unknown
    try {
        result = await refreshSummariesOnly(root, deps)
    } catch (e) {
        failure = e
    }
    const linkDeps = deps.linkFixes === undefined ? (deps.exec ? null : { cli: deps.cli }) : deps.linkFixes
    if (linkDeps) {
        try {
            await refreshLinkFixes(root, linkDeps)
        } catch (e) {
            console.error(`link fixes: ${e instanceof Error ? e.message : String(e)}`)
        }
    }
    if (failure !== undefined) throw failure
    return result
}

async function refreshSummariesOnly(root: string, deps: SummaryRefreshDeps): Promise<string | null> {
    const cli = (deps.cli ?? cliBin)()
    if (!cli || running.has(root)) return null
    running.add(root)
    try {
        const exec = deps.exec ?? ((file, args) => run(file, args, { timeout: REFRESH_TIMEOUT_MS, maxBuffer: 1 << 20 }))
        const { stdout } = await exec(cli, [...REFRESH_ARGS, '--vault', root])
        return stdout.trim()
    } finally {
        running.delete(root)
    }
}
