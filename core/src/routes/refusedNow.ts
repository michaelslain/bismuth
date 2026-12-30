import { AppError } from '../error'
import type { FileCheck } from '../noteEdits'
import type { RouteContext } from './context'

type Gate = Pick<RouteContext, 'writeRefusedFor' | 'denyEntriesAfterRead' | 'hiddenNow' | 'requestChannel'>

/** Whether the caller of `req` may not change a note, as it is on the disk now; `read` is its text, where it is at hand. */
export const refusedNow = (ctx: Gate, req: Request) => async (path: string, read?: string): Promise<boolean> =>
    (await ctx.writeRefusedFor(req, ctx.denyEntriesAfterRead))(path) || ctx.hiddenNow(req, path, read)

/** For an edit to ask once it holds the file: a note can be hidden from an agent after `mutatingHandler` let its request in,
 *  while that waits for the file. Undefined for the person at the app, who is never refused. */
export const refuseHidden = (ctx: Gate, req: Request): FileCheck | undefined =>
    ctx.requestChannel(req) === 'owner'
        ? undefined
        : async (file, text) => {
              if (await refusedNow(ctx, req)(file, text)) throw new AppError('EINVAL', 'forbidden', 403)
          }

/** {@link refuseHidden} for the one file `file`. */
export const refuseHiddenAt = (ctx: Gate, req: Request, file: string): ((text: string) => Promise<void>) | undefined => {
    const refuse = refuseHidden(ctx, req)
    return refuse && (text => refuse(file, text))
}
