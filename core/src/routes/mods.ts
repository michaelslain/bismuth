// core/src/routes/mods.ts: the personal-mods routes. All owner-only: a mod's folder holds code that
// runs in the app, so an agent channel must never list, switch or feed it.
import { ignoreBrokenSettings, setSettingInFile } from '../settings'
import { AppError } from '../error'
import { FAULTS_FILE } from '../mods/types'
import {
    ModInvalidError,
    listMods,
    readModFile,
    recordFault,
    setModEnabled,
    type WriteSetting,
} from '../mods/modStore'
import { modFetch } from '../mods/modFetch'
import { ok, error, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

type Routes = Record<string, Handler>

export default function modsRoutes(ctx: RouteContext): Routes {
    const { cfg } = ctx
    return {
        'GET /mods': ownerOnly(ctx, async () => ok(await listMods(cfg.vault))),
        'GET /mods/file': ownerOnly(ctx, async (_, url) => {
            const id = url.searchParams.get('id') ?? ''
            const path = url.searchParams.get('path') ?? ''
            return new Response(await readModFile(cfg.vault, id, path), {
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
        }),
    }
}

export function modsMutatingRoutes(ctx: RouteContext): Routes {
    const { cfg, mutatingHandler } = ctx
    const write: WriteSetting = (path, value) => setSettingInFile(cfg.vault, path, value)
    const body = async (req: Request): Promise<Record<string, unknown>> => {
        try {
            const b = await req.json()
            if (b && typeof b === 'object') return b as Record<string, unknown>
        } catch {
            // falls through to the 400
        }
        throw new AppError('EINVAL', 'body must be a json object', 400)
    }
    return {
        'POST /mods/switch': ownerOnly(
            ctx,
            mutatingHandler(
                async req => {
                    const b = await body(req)
                    if (typeof b.id !== 'string' || typeof b.on !== 'boolean')
                        return error('id and on are required', 400)
                    try {
                        return ok(await setModEnabled(cfg.vault, b.id, b.on, write))
                    } catch (e) {
                        if (e instanceof ModInvalidError)
                            return Response.json(
                                { error: e.message, problems: e.problems },
                                { status: 400 },
                            )
                        throw e
                    }
                },
                () => ['.settings', FAULTS_FILE],
            ),
        ),
        'POST /mods/fault': ownerOnly(
            ctx,
            mutatingHandler(
                async req => {
                    const b = await body(req)
                    if (
                        typeof b.id !== 'string' ||
                        (b.kind !== 'threw' && b.kind !== 'hung') ||
                        typeof b.message !== 'string' ||
                        typeof b.during !== 'string'
                    )
                        return error('id, kind, message and during are required', 400)
                    return ok(
                        await recordFault(
                            cfg.vault,
                            b.id,
                            { kind: b.kind, message: b.message, during: b.during },
                            // the recorded fault keeps the mod off by itself
                            (path, value) => write(path, value).catch(ignoreBrokenSettings),
                        ),
                    )
                },
                () => ['.settings', FAULTS_FILE],
            ),
        ),
        'POST /mods/fetch': ownerOnly(ctx, async req => {
            const b = await body(req)
            if (typeof b.id !== 'string' || typeof b.url !== 'string')
                return error('id and url are required', 400)
            return ok(await modFetch(cfg.vault, b as never))
        }),
    }
}

