import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { AppError } from '../error'
import { ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { beginLongUserWrite } from '../daemonRuns/userWrites'

/** The app's side of the Anki import. Owner only: it reads a file outside the vault by path. An
 *  agent runs `bismuth import anki`, which checks what is hidden from it. */
export default function ankiImportRoutes(ctx: RouteContext): Record<string, Handler> {
    return {
        // `dryRun` answers what the import would do and writes nothing.
        'POST /import/anki': ownerOnly(ctx, async req => {
            const body = (await req.json()) as { file?: unknown; into?: unknown; dryRun?: unknown }
            const file = typeof body.file === 'string' ? body.file.replace(/^~(?=[/\\])/, homedir()) : ''
            if (!isAbsolute(file))
                throw new AppError('EINVAL', 'give the full path of an .apkg or .colpkg file', 400)
            if (body.into !== undefined && typeof body.into !== 'string')
                throw new AppError('EINVAL', 'into must be a folder', 400)
            if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean')
                throw new AppError('EINVAL', 'dryRun must be true or false', 400)
            const { runAnkiImport } = await import('../ankiImportRunner')
            let written: string[] = []
            let result
            // a daemon run recording meanwhile must not take the imported notes as its own change
            const endWrite = body.dryRun === true ? () => {} : beginLongUserWrite(ctx.cfg.vault, [])
            try {
                result = await runAnkiImport(
                    { file, vault: ctx.cfg.vault, into: body.into, dryRun: body.dryRun },
                    paths => ctx.markSelfWritten((written = paths)),
                )
            } catch (e) {
                ctx.unmarkSelfWritten(written)
                // a worker that died mid-write left files behind; show them
                if (written.length) await ctx.invalidate(...written)
                throw e instanceof AppError ? e : new AppError('EINVAL', (e as Error).message, 400)
            } finally {
                endWrite()
            }
            ctx.rearmSelfWritten(written)
            if (written.length) await ctx.invalidate(...written)
            return ok(result)
        }),
    }
}
