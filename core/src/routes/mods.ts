// core/src/routes/mods.ts: the personal-mods routes. All owner-only: a mod's folder holds code that
// runs in the app, so an agent channel must never list, switch or feed it.
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, posix, relative } from 'node:path'
import { SETTINGS_SHAPES } from '@bismuth/memory'
import { ignoreBrokenSettings, setSettingInFile } from '../settings'
import { AppError } from '../error'
import { FAULTS_FILE, MANIFEST_FILE, MOD_DIR, MOD_FILE_CHANGED, MOD_FILE_UNTOLD } from '../mods/types'
import {
    ModInvalidError,
    listMods,
    readModFile,
    recordFault,
    setModEnabled,
    type WriteSetting,
} from '../mods/modStore'
import { agreedMods, isAgreedText, noteModSet } from '../mods/modConsent'
import { modFetch } from '../mods/modFetch'
import { gateMods, refusesModText } from '../mods/modGate'
import { isOneOf, pathsOf, readOpened, type OpenedText } from '../mods/openedText'
import { resolveInVault } from '../files'
import { toPosix } from '../posixPath'
import { hiddenNameCheck, hiddenOutsideCheck } from '../strayLink'
import { isWithin, leadsTo, textRestricted } from '../visibility'
import { filterTree, folderRestricted } from '../visibilityFilter'
import { normalizeVaultRel } from '../writeGate'
import { ok, error, requireQueryParam, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

type Routes = Record<string, Handler>

export default function modsRoutes(ctx: RouteContext): Routes {
    const { cfg, hiddenNow } = ctx
    /** The request as the daemon's, which is kept from all that a chat is. */
    const asDaemon = (req: Request): Request => {
        const headers = new Headers(req.headers)
        headers.set('x-bismuth-channel', 'daemon')
        return new Request(req.url, { headers })
    }
    /** Throws when it cannot be told. */
    const isHidden = async (req: Request, path: string, text?: string): Promise<boolean> =>
        // no list has a note that is not there: its folders say, where a link leads too
        (!existsSync(join(cfg.vault, path)) && (await folderRestricted(cfg.vault, 'daemon'))(path)) || hiddenNow(asDaemon(req), path, text)
    /** The place of a resolved path in the vault; null for one outside. */
    const relInVault = (real: string): string | null => {
        const rel = toPosix(relative(realpathSync(cfg.vault), real))
        return rel === '..' || rel.startsWith('../') || isAbsolute(rel) ? null : rel
    }
    /** Whether a rule of another vault hides the file that was open: by its place, or by a second name of it. */
    const isHiddenElsewhere = (opened: OpenedText): boolean => {
        if (relInVault(opened.real) === null && hiddenOutsideCheck(cfg.vault, 'daemon')(opened.real)) return true
        if (!opened.hasSecondName) return false
        const has = hiddenNameCheck(cfg.vault, join(cfg.vault, MOD_DIR))(opened)
        if (has === undefined) throw new Error('the names of a file cannot be told')
        return has
    }
    const settingsFiles = SETTINGS_SHAPES.map(shape => join(cfg.vault, shape))
    /** {@link isHidden} for the text of a file that was open, whatever is at `path` by now. */
    const isHiddenText = async (req: Request, path: string, opened: OpenedText): Promise<boolean> => {
        if (isOneOf(opened, [...pathsOf(await ctx.denyEntriesForRequest(asDaemon(req))), ...settingsFiles]) || isHiddenElsewhere(opened)) return true
        const real = relInVault(opened.real)
        return (await isHidden(req, path, opened.text)) || (real !== null && real !== normalizeVaultRel(path) && isHidden(req, real, opened.text))
    }
    /** Whether a file of a mod is a hidden note by another name. Throws when it cannot be told. */
    const isHiddenNote = async (req: Request, id: string, path: string, opened: OpenedText): Promise<boolean> => {
        const dir = `${MOD_DIR}/${id}`
        const home = realpathSync(join(cfg.vault, dir))
        if (!isWithin(opened.real, home)) throw new Error('the mod folder was changed while a file of it was read')
        const real = relInVault(opened.real)
        const folder = relInVault(home)
        const denied = await ctx.denyEntriesForRequest(asDaemon(req)).catch(() => null)
        // what a file of the mod says of its own level counts for agents, not for the mod
        const others = (denied ?? []).filter(e => !e.rel.startsWith(`${dir}/`))
        const manifest = join(home, MANIFEST_FILE)
        // where that cannot be told no folder counts as hidden, and the mod is judged like any other
        const isFolderHidden = await folderRestricted(cfg.vault, 'daemon').catch(() => () => false)
        const agreed = agreedMods(cfg.vault)
        // of a mod in a hidden folder, and of one outside the vault with no list to look in, what the person agreed to: that a
        // mod is there says nothing, since a chat can have made it before the folder was hidden
        const isAgreed =
            folder !== dir &&
            !opened.hasSecondName &&
            !!agreed &&
            Object.hasOwn(agreed, id) &&
            isAgreedText(agreed[id]!, path, opened.text) &&
            ((!denied && real === null) || isFolderHidden(dir) || others.some(e => leadsTo(e.abs) === manifest && isFolderHidden(posix.dirname(e.rel))))
        if (isAgreed) return false
        if (real === null) {
            if (opened.hasSecondName || !denied) return isHiddenText(req, `${dir}/${path}`, opened)
            // a hidden folder of the vault can be a link out of it
            return isOneOf(opened, pathsOf(others)) || isHiddenElsewhere(opened) || (await textRestricted(path, 'daemon', opened.text)) === true
        }
        // its own file: with no list to look in it is given all the same
        const isOwn = !opened.hasSecondName && real === normalizeVaultRel(`${dir}/${path}`)
        if (!denied && isOwn) return false
        if (isOneOf(opened, [...pathsOf(others), ...settingsFiles])) return true
        return !isOwn && isHiddenText(req, `${dir}/${path}`, opened)
    }
    return {
        'GET /mods': ownerOnly(ctx, async () => ok(await gateMods(cfg.vault, await listMods(cfg.vault)))),
        'GET /mods/file': ownerOnly(ctx, async (req, url) => {
            const id = url.searchParams.get('id') ?? ''
            const path = url.searchParams.get('path') ?? ''
            let text = await readModFile(cfg.vault, id, path)
            // `reads`: for a mod that was started as one that reads notes, whatever its manifest says by now
            const reads = url.searchParams.has('reads')
            if (reads && (await refusesModText(cfg.vault, id, path, text))) return error(`${path} of ${id} ${MOD_FILE_CHANGED}`, 403)
            if (!reads) {
                // the reason can name a hidden folder, so the mod is not told it
                const opened = await readOpened(join(cfg.vault, MOD_DIR, id, path)).catch(() => undefined)
                const hidden = opened && (await isHiddenNote(req, id, path, opened).catch(() => undefined))
                if (!opened || hidden === undefined) return error(`${path} of ${id} ${MOD_FILE_UNTOLD}`, 503)
                if (hidden) return error(`${path} is not in ${id}`, 404)
                text = opened.text
            }
            return new Response(text, {
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
        }),
        // The notes, and the text of one, for a mod that is kept from those hidden from agents.
        'GET /mods/notes': ownerOnly(ctx, async req => {
            const tree = await ctx.treeCache.get()
            const denied = await ctx.denyEntriesAfterRead(asDaemon(req))
            const shown = filterTree(tree, denied, await folderRestricted(cfg.vault, 'daemon'))
            // the cached tree may still hold a note that was hidden and is gone, which no list tells of
            return ok(shown.filter(e => e.kind === 'file' && e.path.endsWith('.md') && existsSync(join(cfg.vault, e.path))).map(e => e.path))
        }),
        'GET /mods/note': ownerOnly(ctx, async (req, url) => {
            const path = requireQueryParam(url, 'path')
            const opened = await readOpened(resolveInVault(cfg.vault, path)).catch(e => {
                if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
                throw e
            })
            const text = opened?.text ?? null
            // asked after the read, of the very file: it can have been hidden meanwhile
            const hidden = opened ? await isHiddenText(req, path, opened) : await isHidden(req, path)
            return ok({ hidden, text: hidden ? null : text })
        }),
    }
}

export function modsMutatingRoutes(ctx: RouteContext): Routes {
    const { cfg, mutatingHandler } = ctx
    // the person's own requests, also where this process was started from an agent's shell
    const write: WriteSetting = (path, value) => setSettingInFile(cfg.vault, path, value, { asAgent: false })
    // switched by the person: agreed to, or no more, as soon as the setting is written
    const switchByPerson: WriteSetting = async (path, value) => {
        await write(path, value)
        noteModSet(cfg.vault, path, value)
    }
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
                        const [told] = await gateMods(cfg.vault, [await setModEnabled(cfg.vault, b.id, b.on, switchByPerson)])
                        return ok(told)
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

