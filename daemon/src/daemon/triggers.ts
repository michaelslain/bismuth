import { processPageTriggers } from './pages'
import { processButtonTriggers } from './buttons'
import { loadEnabledVaults } from '../lib/registry.ts'
import { eachVault } from '../lib/eachVault.ts'
import type { VaultContext } from '../lib/config.ts'

/**
 * Scan every enabled vault's trigger dir for files written by the MCP server and
 * fire those jobs. Driven by the single trigger interval. `processCronTriggers` is cron.ts's
 * per-vault drain (it needs the scheduler's running-job state), passed in so this module never
 * imports cron.ts.
 */
export async function processAllTriggers(
    processCronTriggers: (ctx: VaultContext) => Promise<void>,
): Promise<void> {
    await eachVault('cron-triggers', await loadEnabledVaults(), async ctx => {
        await processCronTriggers(ctx)
        // Daemon-inbox pages (core/src/daemonPages.ts) share this same trigger dir contract and
        // 5s cadence, but fire a one-shot isolated session per approved page rather than a
        // recurring cron job — see pages.ts. Runs after crons so a cron doesn't wait on it.
        await processPageTriggers(ctx)
        // ```button prompt jobs (core/src/buttons): same contract, see buttons.ts.
        await processButtonTriggers(ctx)
    })
}
