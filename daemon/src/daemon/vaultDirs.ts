// daemon/src/daemon/vaultDirs.ts
// The folders and first files that the daemon gives a vault when its brain starts.
import { lstatSync, mkdirSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { PAGES } from '../../../core/src/daemonPages.ts'
import { makeKeptFolder } from '../../../core/src/keptFolder.ts'
import type { VaultContext } from '../lib/config.ts'
import { inOwnFolder, isOwnFolder } from '../lib/ownFolder.ts'
import { reconcileSeeds } from './seeds.ts'

/** A vault's brain dirs under <root>/.daemon, created before we touch its state. */
export async function ensureVaultDirs(ctx: VaultContext, log: (message: string) => void): Promise<void> {
    makeKeptFolder(ctx.root, '.daemon')
    // nothing is made in a hidden folder that the whole `.daemon` leads to
    if (!isOwnFolder(ctx, ctx.daemonDir)) return
    inOwnFolder(ctx, ctx.daemonDir, () => {
        for (const name of [ctx.memoryDir, ctx.cronsDir, ctx.processesDir, ctx.logsDir].map(dir => basename(dir))) {
            // the app may make it in the same moment
            if (!lstatSync(name, { throwIfNoEntry: false })) mkdirSync(name, { recursive: true })
            // a link to a folder that is not there now, such as one on a drive
            if (!statSync(name).isDirectory()) throw new Error(`.daemon/${name} is no folder`)
        }
    })
    makeKeptFolder(ctx.root, PAGES)

    // Seed every registered default that's MISSING (identity, the default crons, and any seedable
    // added in future versions) in one declarative, incremental pass — a new default lands here on
    // the next brain-start for already-set-up vaults too. Refreshable seeds (the default crons) also
    // get upgraded in place IF the on-disk file still matches a known prior stock version — a
    // user-customized cron is never touched. See seeds.ts.
    const seeded = await reconcileSeeds(ctx)
    if (seeded.refreshed.length > 0)
        log(
            `[${ctx.name}] upgraded seeded crons: ${seeded.refreshed.join(', ')}`,
        )
    if (seeded.customized.length > 0)
        log(
            `[${ctx.name}] left customized crons untouched: ${seeded.customized.join(', ')}`,
        )
}
