import { error, ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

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
            const saved = await saveClip(ctx.cfg.vault, { url })
            // The watcher will notice the new file too; these drop its echo, so one save is one refresh.
            ctx.markSelfWritten([saved.path])
            ctx.rearmSelfWritten([saved.path])
            await ctx.invalidate(saved.path)
            return ok(saved)
        }),
    }
}
