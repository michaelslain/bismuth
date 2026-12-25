// Fixes for the `links` base source: accept a fix, refuse one, undo, ask the ai for fixes, find or
// make the base. The work is in linkFix/service.ts; these routes add the access rules (a hidden note
// answers as if it did not exist, a write area is forbidden) and the mutating marks.
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { AppError } from '../error'
import { resolveInVault } from '../files'
import { isDeniedPath } from '../visibility'
import { hiddenBy } from '../visibilityFilter'
import { isOwnerWriteArea, normalizeVaultRel } from '../writeGate'
import { acceptLinkFix, linksBase, undoLinkFix } from '../linkFix/service'
import { suggestFor } from '../linkFix/suggestService'
import { LINK_FIXES_FILE, setIgnored } from '../linkFix/store'
import type { LinkFix, LinkUndo } from '../linkFix/types'
import { ownerOnly } from './ownerOnly'
import { error, ok, type Handler, type RouteContext } from './context'

/** Most problems one `POST /links/suggest` carries: one turn's worth. */
const SUGGEST_IDS = 20

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0

function readFix(v: unknown): LinkFix {
    const f = (v ?? {}) as Record<string, unknown>
    switch (f.kind) {
        case 'retarget':
        case 'relate':
            if (text(f.to)) return { kind: f.kind, to: f.to }
            break
        case 'create':
            if (text(f.path)) return { kind: 'create', path: f.path }
            break
        case 'unlink':
        case 'leave':
            return { kind: f.kind }
    }
    throw new AppError('EINVAL', 'fix is not a link fix', 400)
}

async function body(req: Request): Promise<Record<string, unknown>> {
    try {
        const b = await req.json()
        if (b && typeof b === 'object') return b as Record<string, unknown>
    } catch {
        // falls through
    }
    throw new AppError('EINVAL', 'body must be a JSON object', 400)
}

export default function linksMutatingRoutes(ctx: RouteContext): Record<string, Handler> {
    const { cfg, mutatingHandler, requestChannel, denyEntriesForRequest } = ctx

    /** The vault-relative path as given and as symlinks resolve it. */
    const forms = (rel: string): string[] => {
        const out = [normalizeVaultRel(rel)]
        try {
            const root = realpathSync(cfg.vault)
            const real = relative(root, realpathSync(resolveInVault(cfg.vault, rel)))
            if (real !== '..' && !real.startsWith(`..${sep}`) && !isAbsolute(real)) out.push(real)
        } catch {
            // a path that does not exist yet has only its given form
        }
        return out
    }

    /** A non-owner request: a note hidden from its channel is `not found`, a write area `forbidden`. */
    const refuse = async (req: Request, paths: string[]): Promise<Response | null> => {
        if (requestChannel(req) === 'owner') return null
        const denied = await denyEntriesForRequest(req)
        for (const p of paths.flatMap(forms)) if (isDeniedPath(denied, p)) return error('not found', 404)
        if (paths.some(p => forms(p).some(f => isOwnerWriteArea(f)))) return error('forbidden', 403)
        return null
    }

    return {
        'POST /links/accept': mutatingHandler(
            async req => {
                const b = await body(req)
                if (!text(b.id) || !text(b.path)) throw new AppError('EINVAL', 'id and path are required', 400)
                const fix = readFix(b.fix)
                const named = fix.kind === 'retarget' || fix.kind === 'relate' ? [fix.to] : fix.kind === 'create' ? [fix.path] : []
                const refused = await refuse(req, [b.path, ...named])
                if (refused) return refused
                const hidden = hiddenBy(await denyEntriesForRequest(req))
                return ok(await acceptLinkFix(cfg.vault, { id: b.id, path: b.path, fix, hidden }))
            },
            b => [b?.path, b?.fix?.kind === 'create' ? b.fix.path : undefined].filter(text),
        ),

        'POST /links/ignore': mutatingHandler(
            async req => {
                const b = await body(req)
                if (!text(b.id) || !text(b.path) || typeof b.ignored !== 'boolean')
                    throw new AppError('EINVAL', 'id, path and ignored are required', 400)
                const refused = await refuse(req, [b.path])
                if (refused) return refused
                await setIgnored(cfg.vault, b.id, b.ignored)
                return ok({})
            },
            () => LINK_FIXES_FILE,
            // the store is this route's own; what the caller names is checked above
            () => [],
        ),

        'POST /links/undo': mutatingHandler(
            async req => {
                const b = await body(req)
                const u = b.undo as Partial<LinkUndo> | undefined
                if (!u || !text(u.path) || typeof u.after !== 'string' || !(u.before === null || typeof u.before === 'string'))
                    throw new AppError('EINVAL', 'undo is not an undo', 400)
                const refused = await refuse(req, [u.path])
                if (refused) return refused
                await undoLinkFix(cfg.vault, { path: u.path, before: u.before, after: u.after })
                return ok({})
            },
            b => b?.undo?.path,
        ),

        // Sends note text to the vault's ai: owner only. It writes the suggestions it gets.
        'POST /links/suggest': ownerOnly(
            ctx,
            mutatingHandler(
                async req => {
                    const b = await body(req)
                    if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > SUGGEST_IDS || !b.ids.every(text))
                        throw new AppError('EINVAL', `ids must hold 1 to ${SUGGEST_IDS} problem ids`, 400)
                    return ok(await suggestFor(cfg.vault, { ids: b.ids as string[] }))
                },
                () => LINK_FIXES_FILE,
            ),
        ),

        // Not a mutatingHandler: what it writes (the base) is only known once it has looked.
        'POST /links/base': async req => {
            if (requestChannel(req) !== 'owner') return error('forbidden', 403)
            const guess = 'broken and lonely notes.base.jsonl'
            ctx.markSelfWritten([guess])
            let r: { path: string; created: boolean }
            try {
                r = await linksBase(cfg.vault)
            } catch (e) {
                ctx.unmarkSelfWritten([guess])
                throw e
            }
            if (!r.created) ctx.unmarkSelfWritten([guess])
            else {
                ctx.rearmSelfWritten([guess])
                await ctx.invalidate(r.path)
            }
            return ok(r)
        },
    }
}
