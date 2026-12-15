import { error, ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { beginLongUserWrite } from '../daemonRuns/userWrites'

/** Saving a web page from the app: the same download, checks and note as `bismuth clip <url>`. */
export default function clipRoutes(ctx: RouteContext): Record<string, Handler> {
    return {
        // Owner only: it makes this machine fetch an address the caller picked. The note's name is
        // known only once it is saved, so this marks and invalidates its own path instead of being a
        // mutating handler.
        'POST /clip': ownerOnly(ctx, async req => {
            const { url } = (await req.json()) as { url?: unknown }
            if (typeof url !== 'string' || !url.trim()) return error('url is required', 400)
            // Loaded here, not at the top: the page converter is heavy and most sessions never need it.
            const { saveClip } = await import('../webClip/saveClip')
            // The note's name is not known yet, so the save is noted as anything: a daemon run
            // recording meanwhile does not take the clip as its own change (daemonRuns/userWrites.ts).
            const endWrite = beginLongUserWrite(ctx.cfg.vault, [])
            const saved = await saveClip(ctx.cfg.vault, { url }).finally(endWrite)
            // The watcher will notice the new file too; these drop its echo, so one save is one refresh.
            const written = [saved.path, ...(saved.images ?? [])]
            ctx.markSelfWritten(written)
            ctx.rearmSelfWritten(written)
            for (const path of written) await ctx.invalidate(path)
            return ok(saved)
        }),
    }
}
