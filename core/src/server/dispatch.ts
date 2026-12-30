// core/src/server/dispatch.ts

import { AppError } from '../error'
import { recordServerError } from '../appErrors'
import { namedFileInTheWay } from '../heldFolder'
import { error, withCors, type Handler } from '../routes/context'
import { claimedChannel, FILTERED_HEADER } from '../ownerToken'
import { refuseAgentGet } from './agentRoutes'
import type { CoreConfig } from '../server'

/** Runs the route table for a request: handler lookup, CORS, and the 5xx error log. */
export async function dispatchRoute(
    req: Request,
    url: URL,
    cfg: CoreConfig,
    routes: Record<string, Handler>,
    mutatingRoutes: Record<string, Handler>,
): Promise<Response> {
    const route = `${req.method} ${url.pathname}`
    const handler = routes[route] ?? mutatingRoutes[route]

    if (!handler) {
        return withCors(error('not found', 404), req)
    }

    const channel = req.method === 'GET' ? claimedChannel(req.headers, req.method, url.pathname) : 'owner'
    const refused = await refuseAgentGet(cfg.vault, url.pathname, channel)
    if (refused) return withCors(refused, req)

    // Every 5xx core answers lands in the error log (`bismuth errors`), whether the handler
    // threw or returned it, so a failure a window only showed as a toast is still on record.
    try {
        const res = await handler(req, url, cfg)
        if (channel !== 'owner') res.headers.set(FILTERED_HEADER, channel)
        if (res.status >= 500) {
            const body = await res
                .clone()
                .text()
                .catch(() => '')
            recordServerError(route, body || `HTTP ${res.status}`, {
                vault: cfg.vault,
            })
        }
        return withCors(res, req)
    } catch (thrown) {
        const e = namedFileInTheWay(thrown)
        const err =
            e instanceof AppError
                ? e
                : new AppError('INTERNAL_ERROR', (e as Error).message, 500)
        if (err.statusCode >= 500)
            recordServerError(route, err.message, {
                stack: (e as Error)?.stack,
                vault: cfg.vault,
            })
        return withCors(error(err.message, err.statusCode), req)
    }
}
