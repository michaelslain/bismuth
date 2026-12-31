// What the person is asked about the old copies of a note that was hidden, and their answer (oldCopies/). The answers name
// hidden notes, so both are the person's alone.
import { closeAsk, deleteOldCopies, openAsks } from '../oldCopies'
import { loadState } from '../oldCopies/known'
import { createError } from '../error'
import { ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

export default function oldCopiesRoutes(ctx: RouteContext): Record<string, Handler> {
    return {
        'GET /old-copies': ownerOnly(ctx, async () => ok({ asks: await openAsks(ctx.cfg.vault) })),
    }
}

export function oldCopiesMutatingRoutes(ctx: RouteContext): Record<string, Handler> {
    const { vault } = ctx.cfg
    return {
        // Changes no note: the copies are in the git folder and outside the vault. One delete of a long history takes a
        // while, and the answer comes at its end.
        'POST /old-copies': ownerOnly(ctx, async req => {
            const { id, choice } = ((await req.json().catch(() => null)) ?? {}) as { id?: unknown; choice?: unknown }
            if (typeof id !== 'string' || (choice !== 'keep' && choice !== 'delete')) throw createError('EINVAL', 'id and choice (keep or delete) are required')
            const ask = loadState(vault)?.asks.find(a => a.id === id)
            if (!ask) throw createError('ENOENT', 'that question was answered already')
            // closed only once the copies went: one that fails is asked again
            const result = choice === 'delete' ? await deleteOldCopies(vault, ask.paths) : { deleted: 0 }
            closeAsk(vault, id)
            // another window of the vault may show it too
            ctx.sse.publish({ asks: true })
            return ok({ deleted: result.deleted })
        }),
    }
}
