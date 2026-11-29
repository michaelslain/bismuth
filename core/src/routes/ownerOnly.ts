import { error, type Handler, type RouteContext } from './context'

/** Refuses a request that did not come from the owner channel with `forbidden` (403) before the
 *  handler runs. Wrap every route that writes settings, reads past chats, sends text off the machine
 *  or runs programs: an agent channel must never reach it. */
export function ownerOnly(
    ctx: Pick<RouteContext, 'requestChannel'>,
    handler: Handler,
): Handler {
    return (req, url, cfg) =>
        ctx.requestChannel(req) === 'owner'
            ? handler(req, url, cfg)
            : error('forbidden', 403)
}
