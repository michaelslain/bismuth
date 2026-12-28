import type { VaultContext } from './config.ts'
import { safeTick } from './safeTick.ts'

/** Run `fn` for each vault in turn; one vault's throw is logged with its name and the rest still run. */
export async function eachVault(
    name: string,
    vaults: VaultContext[],
    fn: (ctx: VaultContext) => Promise<void>,
): Promise<void> {
    for (const ctx of vaults)
        await safeTick(`${name} ${ctx.name}`, () => fn(ctx))
}
