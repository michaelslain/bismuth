// Which lines of a note an ai wrote, for the app that draws them, and taking a mark away. Only the person's: an agent
// asks with `bismuth note ai-lines`, and never takes its own marks away.
import { clearAiLines, isMarkable, readLedger } from '../aiLines/store'
import { AppError } from '../error'
import { resolveInVault } from '../files'
import { normalizeVaultRel } from '../writeGate'
import { ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

export default function aiLinesRoutes(ctx: RouteContext): Record<string, Handler> {
    const { vault } = ctx.cfg
    const note = (path: unknown): string => {
        if (typeof path !== 'string' || path === '') throw new AppError('EINVAL', 'path is not a note', 400)
        resolveInVault(vault, path) // throws outside the vault
        return normalizeVaultRel(path)
    }
    return {
        'GET /ai-lines': ownerOnly(ctx, async (_req, url) => {
            const path = note(url.searchParams.get('path'))
            return ok({ ledger: isMarkable(path) ? readLedger(vault, path) : null })
        }),
        'POST /ai-lines/clear': ownerOnly(ctx, async req => {
            const { path, text, lines } = (await req.json().catch(() => ({}))) as Record<string, unknown>
            const isLines = Array.isArray(lines) && lines.every(n => Number.isInteger(n) && n > 0)
            if (typeof text !== 'string' || (lines !== undefined && !isLines)) throw new AppError('EINVAL', 'text is a string and lines a list of line numbers', 400)
            clearAiLines(vault, note(path), text, lines as number[] | undefined)
            return ok({ ok: true })
        }),
    }
}
