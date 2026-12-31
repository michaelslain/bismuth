// core/src/askRoute.ts
// `POST /ask`: `bismuth ask` for a caller that cannot start an ai turn itself, an agent whose shell and tools
// all run inside a sandbox. The app gathers the documents under the caller's own deny list and runs the turn,
// held to what the vault hides from that caller.
import { join } from 'node:path'
import type { TurnHold } from './agentBackends/confinement'
import { askVault, gatherAskDocs } from './askVault'
import { chatProviderOf } from './chatProviderSetting'
import { AppError } from './error'
import { hybridSearch } from './hybridSearch'
import { hasSummaries } from './noteSummaries'
import type { RequestChannel } from './ownerToken'
import { readDeniedIn } from './readDenied'
import { error } from './routes/context'
import { readDaemonEnabledSync } from './settings'
import { opensSettings } from './settingsPlace'
import { buildDenyPaths, type DenyEntry } from './visibility'

/** Most search hits one question reads. */
const MAX_LIMIT = 50

/** What an ai turn run for `channel` is held to: nothing for the owner. */
export const holdFor = (vault: string, channel: RequestChannel): TurnHold | undefined =>
    channel === 'owner' ? undefined : { vaults: [vault], channel }

export async function askRoute(
    req: Request,
    ctx: { vault: string; deny: DenyEntry[]; channel: RequestChannel; sameVault: (vault: string) => boolean },
    deps: { ask?: typeof askVault } = {},
): Promise<Response> {
    const body = (await req.json().catch(() => ({}))) as { question?: unknown; limit?: unknown; model?: unknown; vault?: unknown }
    if (typeof body.question !== 'string' || !body.question.trim()) return error('question is required', 400)
    if (typeof body.vault === 'string' && !ctx.sameVault(body.vault)) return error('this app serves another vault', 409)
    const { vault, deny } = ctx
    const question = body.question
    const limit = typeof body.limit === 'number' && body.limit >= 1 ? Math.min(Math.floor(body.limit), MAX_LIMIT) : 10
    try {
        const hold = holdFor(vault, ctx.channel)
        // a note hidden from ai never reaches a backend, whoever asks
        const aiDeny = await buildDenyPaths(vault, 'chat')
        const found = await hybridSearch(vault, question, { limit, deny, channel: ctx.channel === 'daemon' ? 'daemon' : 'chat', agent: ctx.channel !== 'owner' })
        const docs = await gatherAskDocs({
            vault,
            question,
            now: new Date(),
            memoryDir: readDaemonEnabledSync(vault) ? join(vault, '.daemon', 'memory') : null,
            channel: ctx.channel === 'daemon' ? 'daemon' : 'chat',
            hits: found.hits.filter(h => h.kind !== 'chat').map(h => h.path),
            allowed: p => !(ctx.channel !== 'owner' && opensSettings(vault, p)) && !readDeniedIn(vault, deny, p) && !readDeniedIn(vault, aiDeny, p),
            currentSummariesOnly: hold !== undefined,
        })
        const r = await (deps.ask ?? askVault)({
            vault,
            question,
            docs,
            chatProvider: await chatProviderOf(vault),
            ...(hold ? { hold } : {}),
            ...(typeof body.model === 'string' && body.model ? { model: body.model } : {}),
        })
        return Response.json({ ...r, summariesBuilt: hasSummaries(vault) })
    } catch (e) {
        return error((e as Error).message || 'ask failed', e instanceof AppError ? e.statusCode : 500)
    }
}
