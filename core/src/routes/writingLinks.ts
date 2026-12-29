import { beginLongUserWrite } from '../daemonRuns/userWrites'
import type { MoveLinksOpts } from '../linkFix/moveLinks'
import type { RouteContext } from './context'

/** How the server writes the links that follow a move: marked as its own for the watcher, noted as the person's
 *  when it is `asPerson`, and read again by whatever shows them. */
export const writingLinks = (
    ctx: Pick<RouteContext, 'cfg' | 'markSelfWritten' | 'rearmSelfWritten' | 'invalidate'>,
    asPerson: boolean,
): NonNullable<MoveLinksOpts['around']> =>
    async (paths, write) => {
        const end = asPerson ? beginLongUserWrite(ctx.cfg.vault, paths) : undefined
        ctx.markSelfWritten(paths)
        try {
            return await write()
        } finally {
            ctx.rearmSelfWritten(paths)
            end?.()
            await ctx.invalidate(...paths)
        }
    }
