// core/src/routes/agentProvider.ts
// One ai provider's version, update, config file and terminal (docs/api/http-reference.md). All
// owner-only: they run installers, start programs, and read and write a file outside the vault.
import { randomUUID } from 'node:crypto'
import { AppError } from '../error'
import { providerId, readProviderConfig, saveProviderConfig } from '../agentBackends/providerConfig'
import { providerSchema } from '../agentBackends/providerSchema'
import { providerStatus, updateProvider } from '../agentBackends/providerUpdates'
import { resolveTarget, sendCommand } from '../uiControl'
import { ok, error, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

type Routes = Record<string, Handler>

async function body(req: Request): Promise<Record<string, unknown>> {
    const b = await req.json().catch(() => null)
    if (b && typeof b === 'object' && !Array.isArray(b)) return b as Record<string, unknown>
    throw new AppError('EINVAL', 'body must be a json object', 400)
}

export default function agentProviderRoutes(ctx: RouteContext): Routes {
    return {
        'GET /agents/provider': ownerOnly(ctx, async (_, url) =>
            ok(
                await providerStatus(providerId(url.searchParams.get('id')), {
                    latest: url.searchParams.get('latest') === '1',
                }),
            ),
        ),
        // Starts in the background: poll GET /agents/provider until `updating` is false.
        'POST /agents/provider/update': ownerOnly(ctx, async req => {
            const id = providerId((await body(req)).id)
            void updateProvider(id)
            return ok(await providerStatus(id))
        }),
        'GET /agents/provider/config': ownerOnly(ctx, async (_, url) =>
            ok(await readProviderConfig(providerId(url.searchParams.get('id')))),
        ),
        // What that file may hold, as the provider publishes it.
        'GET /agents/provider/schema': ownerOnly(ctx, async (_, url) =>
            ok({ schema: await providerSchema(providerId(url.searchParams.get('id'))) }),
        ),
        'POST /agents/provider/config': ownerOnly(ctx, async req => {
            const b = await body(req)
            if (typeof b.text !== 'string' || (b.was !== null && typeof b.was !== 'string'))
                return error('text and was (the text it was edited from, or null) are required', 400)
            return ok(await saveProviderConfig(providerId(b.id), b.text, b.was))
        }),
        // Opens a terminal tab in the app's window with the provider running in it.
        'POST /agents/provider/open': ownerOnly(ctx, async req => {
            const b = await body(req)
            const start = providerId(b.id)
            if (!(await providerStatus(start)).installed) return error(`${start} is not installed`, 404)
            const target = resolveTarget(typeof b.windowId === 'string' ? b.windowId : undefined)
            if (!target.ok) return error(target.error, target.status)
            return ok(await sendCommand(target.id, 'open-tab', { content: `::term:${randomUUID()}`, start }))
        }),
    }
}
