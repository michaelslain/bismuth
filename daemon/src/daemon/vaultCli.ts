// One `bismuth` run against a vault, for the refreshes the daemon only schedules
// (summaryRefresh.ts, linkFixRefresh.ts).
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cliBin } from '../../../core/src/installedTools.ts'

const run = promisify(execFile)
/** A refresh outliving this is killed; what it saved stays and the next run goes on from there. */
const REFRESH_TIMEOUT_MS = 30 * 60_000

export type VaultCliDeps = {
    cli?: () => string | undefined
    exec?: (file: string, args: string[]) => Promise<{ stdout: string }>
}

/** Run `args` against one vault and return its output; null when there is no CLI or `running`
 *  already holds the vault. */
export async function runVaultCli(
    args: string[],
    running: Set<string>,
    root: string,
    deps: VaultCliDeps,
): Promise<string | null> {
    const cli = (deps.cli ?? cliBin)()
    if (!cli || running.has(root)) return null
    running.add(root)
    try {
        const exec = deps.exec ?? ((file, args) => run(file, args, { timeout: REFRESH_TIMEOUT_MS, maxBuffer: 1 << 20 }))
        const { stdout } = await exec(cli, [...args, '--vault', root])
        return stdout.trim()
    } finally {
        running.delete(root)
    }
}
