import { appendJot, readJotConfig, resolveJotNote, saveJotNote } from '../jot'
import { jotPlace } from '../jotText'
import { holdNote } from '../noteWriteLock'
import { ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { ownerWrite } from './ownerWrite'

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
            const jot = await readJotConfig(cfg.vault)
            const at = jot.dateTime ? new Date() : undefined
            if (jot.separateNotes) {
                // The note's name is known only once it is made, so the write is noted as its folder
                // and marked after.
                const path = await ownerWrite(cfg.vault, [jot.folder], () => saveJotNote(cfg.vault, jot.folder, text, at))
                markSelfWritten([path])
                rearmSelfWritten([path])
                await invalidate(path)
                return ok({ path, place: jotPlace(path, true) })
            }
            const path = await resolveJotNote(cfg.vault, jot.note)
            markSelfWritten([path])
            try {
                await ownerWrite(cfg.vault, [path], () =>
                    holdNote(cfg.vault, path, async () => appendJot(cfg.vault, path, text, at)),
                )
            } catch (e) {
                unmarkSelfWritten([path])
                throw e
            }
            rearmSelfWritten([path])
            await invalidate(path)
            return ok({ path, place: jotPlace(path, false) })
        }),
    }
}
