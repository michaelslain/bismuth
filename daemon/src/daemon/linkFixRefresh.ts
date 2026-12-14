// Keeps a vault's link fixes coming: with each refresh the daemon runs
// `bismuth links suggest --if-shown --fast --limit 20 --json`, which asks the vault's ai, on the fast
// tier, for fixes to up to 20 problems (one turn): broken links first, untried ones first, only for
// problems a `links` base in the vault shows, never an ignored one or one that has a fix. `--if-shown`
// makes it a no-op for a vault with no such base, so no ai is called. The CLI owns the feature; the
// daemon only schedules it.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cliBin } from '../../../core/src/installedTools.ts'

const run = promisify(execFile)
const running = new Set<string>()
/** A refresh outliving this is killed; what it saved stays and the next run goes on from there. */
const REFRESH_TIMEOUT_MS = 30 * 60_000

export const LINK_REFRESH_ARGS = ['links', 'suggest', '--if-shown', '--fast', '--limit', '20', '--json']

export type LinkFixRefreshDeps = {
    cli?: () => string | undefined
    exec?: (file: string, args: string[]) => Promise<{ stdout: string }>
}

/** Refresh one vault's link fixes; null when there is no CLI or a refresh for the vault is running. */
export async function refreshLinkFixes(root: string, deps: LinkFixRefreshDeps = {}): Promise<string | null> {
    const cli = (deps.cli ?? cliBin)()
    if (!cli || running.has(root)) return null
    running.add(root)
    try {
        const exec = deps.exec ?? ((file, args) => run(file, args, { timeout: REFRESH_TIMEOUT_MS, maxBuffer: 1 << 20 }))
        const { stdout } = await exec(cli, [...LINK_REFRESH_ARGS, '--vault', root])
        return stdout.trim()
    } finally {
        running.delete(root)
    }
}
