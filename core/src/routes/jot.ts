import { appendJot, DEFAULT_JOT_NOTE, resolveJotNote } from '../jot'
import { holdNote } from '../noteWriteLock'
import { loadAppConfig } from '../settings'
import { ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

export function jotMutatingRoutes(ctx: RouteContext): Record<string, Handler> {
    const { cfg, markSelfWritten, rearmSelfWritten, unmarkSelfWritten, invalidate } = ctx
    return {
        // Owner only: an agent files a jot through the CLI, which checks the note's visibility.
        // Marks and refreshes only the note it writes, as mutatingHandler would with a `pathOf`;
        // the note is only known once `jot.note` is resolved against the vault.
        'POST /jot': ownerOnly(ctx, async req => {
            const { text } = (await req.json()) as { text: string }
            // Read fresh: the cached settings are still the defaults for a moment after boot,
            // and a jot sent then would land in the wrong note.
            const { jot } = await loadAppConfig(cfg.vault)
            const path = await resolveJotNote(cfg.vault, jot?.note ?? DEFAULT_JOT_NOTE)
            markSelfWritten([path])
            try {
                await holdNote(cfg.vault, path, async () => appendJot(cfg.vault, path, text))
            } catch (e) {
                unmarkSelfWritten([path])
                throw e
            }
            rearmSelfWritten([path])
            await invalidate(path)
            return ok({ path })
        }),
    }
}
