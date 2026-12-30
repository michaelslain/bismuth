import { readNote } from '../files'
import { AppError } from '../error'
import { parseBaseFile } from '../bases/parse'
import { resolveSource } from '../bases/source'
import { moveRow, removeRow, restoreRow, reviewRow, updateRow, updateRows, type RowUpdate } from '../noteEdits'
import { todayISO } from '../dates'
import {
    dueCards,
    collectCards,
    noteCards,
    applyReview,
    decksFromCards,
} from '../srs/cards'
import { isReviewResponse, type ReviewResponse } from '../srs/types'
import type { Row, SourceSpec } from '../bases/types'
import { isDeniedPath, type DenyEntry } from '../visibility'
import { aiDenyEntries } from '../linkFix/rows'
import { filterByPath } from '../visibilityFilter'
import { hiddenInFeed, underDenyList } from '../server/denyMemo'
import { fileBasename } from '../pathUtils'
import {
    ok,
    error,
    requireQueryParam,
    type Handler,
    type RouteContext,
} from './context'
import { refuseHidden, refuseHiddenAt } from './refusedNow'

export default function basesRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { denyEntriesForRequest, denyEntriesAfterRead, hiddenNow, rowsCache, tasksCache, cfg } = ctx
    return {
        'GET /base': async (req, url) => {
            const path = requireQueryParam(url, 'file')
            // Owner-token gate: a non-owner request whose channel can't see this base file at all
            // gets the same 403 GET /file gives — checked BEFORE the read, like /file below.
            const denyEntries = await denyEntriesForRequest(req)
            if (isDeniedPath(denyEntries, path)) return error('forbidden', 403)
            // readNote() runs the path through resolveInVault (rejects traversal) and
            // throws on a missing file — both surface as 404, with no separate
            // exists() probe that could leak existence or race the read.
            let text: string
            try {
                text = await readNote(cfg.vault, path)
            } catch {
                return error('not found', 404)
            }
            if (await hiddenNow(req, path, text)) return error('forbidden', 403)
            const name = fileBasename(path)
            return ok(parseBaseFile(text, { name, path }))
        },

        // Single source-resolution endpoint: resolve a SourceSpec (base | notes | tasks)
        // to Row[], following base composition + scoped tasks. Read-only despite POST
        // (the body carries the spec), so it lives here, not in mutatingRoutes.
        'POST /rows': async (req, __) => {
            const { spec } = (await req.json()) as { spec: SourceSpec }
            // Per-resolution memo: base composition + notes/tasks `from:` chains can hit the
            // unscoped vault feeds many times in one call. Memoize the providers so they build
            // (or fetch from the server cache) at most once per /rows. Unscoped only — scoped
            // task extraction bypasses these providers and always runs fresh.
            // Hidden notes are left out while the rows are worked out, not after: a filter on the answer
            // leaves their names in `file.backlinks`, and what they hold in the rows a base picks.
            const rows = await underDenyList(
                () => denyEntriesForRequest(req),
                async denied => {
                    let rowsMemo: Promise<Row[]> | null = null
                    let tasksMemo: Promise<Row[]> | null = null
                    let aiDenyMemo: Promise<DenyEntry[]> | null = null
                    return resolveSource(spec, {
                        hidden: hiddenInFeed(cfg.vault, denied),
                        aiDeny: () => (aiDenyMemo ??= aiDenyEntries(cfg.vault)),
                        root: cfg.vault,
                        today: todayISO(),
                        vaultRows: () => (rowsMemo ??= rowsCache.get()),
                        vaultTasks: () => (tasksMemo ??= tasksCache.get()),
                    })
                },
                // the whole vault's notes and tasks come from a feed, anything else from the disk
                () =>
                    (spec.kind === 'notes' || spec.kind === 'tasks') && !spec.from
                        ? denyEntriesForRequest(req)
                        : denyEntriesAfterRead(req),
            )
            return ok(rows)
        },

        'GET /cards/decks': async (req, __) => {
            const all = await collectCards(cfg.vault)
            const cards = filterByPath(
                all,
                await denyEntriesAfterRead(req),
                c => c.notePath,
            )
            // Recomputed here (rather than calling collectDecks, which re-derives from ITS OWN
            // un-filtered collectCards call) so a restricted note's cards never leak through as deck
            // totals/due-counts — mirrors collectDecks' own aggregation (core/src/srs/cards.ts).
            const today = todayISO()
            return ok(decksFromCards(cards, today))
        },

        'GET /cards/all': async (req, __) => {
            const cards = await collectCards(cfg.vault)
            const denyEntries = await denyEntriesAfterRead(req)
            return ok(filterByPath(cards, denyEntries, c => c.notePath))
        },

        'GET /cards/note': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            const denyEntries = await denyEntriesForRequest(req)
            if (isDeniedPath(denyEntries, path)) return error('forbidden', 403)
            const cards = await noteCards(cfg.vault, path)
            if (await hiddenNow(req, path, true)) return error('forbidden', 403)
            return ok(cards)
        },

        'GET /cards/due': async (req, url) => {
            const deck = url.searchParams.get('deck') ?? undefined
            const cards = await dueCards(cfg.vault, todayISO(), deck)
            const denyEntries = await denyEntriesAfterRead(req)
            return ok(filterByPath(cards, denyEntries, c => c.notePath))
        },
    }
}

export function basesMutatingRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { mutatingHandler, cfg } = ctx
    return {
        // index === null appends a row; otherwise the row at index is replaced. With `was`, what the
        // caller read there, these routes write to the row that reads so or answer 409 (rowOps.ts).
        // With `at`, the `place` a delete answered, a new row goes back to where the deleted one stood.
        'POST /row/update': mutatingHandler(
            async req => {
                const { file, index, note, was, at } = (await req.json()) as RowUpdate & { file: string; at?: unknown }
                if (index === null && at !== undefined) await restoreRow(cfg.vault, file, note, at, refuseHiddenAt(ctx, req, file))
                else await updateRow(cfg.vault, file, index, note, was, refuseHiddenAt(ctx, req, file))
                return ok()
            },
            b => b.file,
        ),

        'POST /rows/update': mutatingHandler(
            async req => {
                const { file, updates } = (await req.json()) as { file: string; updates?: RowUpdate[] }
                await updateRows(cfg.vault, file, updates, refuseHiddenAt(ctx, req, file))
                return ok()
            },
            b => b.file,
        ),

        'POST /row/delete': mutatingHandler(
            async req => {
                const { file, index, was } = (await req.json()) as { file: string; index?: number; was?: unknown }
                const place = await removeRow(cfg.vault, file, index, was, refuseHiddenAt(ctx, req, file))
                // hidden while the row was deleted: its neighbours are not told
                return ok((await ctx.hiddenNow(req, file)) ? {} : { place })
            },
            b => b.file,
        ),

        'POST /row/reorder': mutatingHandler(
            async req => {
                const { file, from, to, was } = (await req.json()) as { file: string; from: number; to: number; was?: unknown }
                await moveRow(cfg.vault, file, from, to, was, refuseHiddenAt(ctx, req, file))
                return ok()
            },
            b => b.file,
        ),

        'POST /cards/review': mutatingHandler(
            async req => {
                const body = (await req.json()) as {
                    id?: string
                    response: ReviewResponse
                    question?: string
                    file?: string
                    index?: number
                    was?: RowUpdate['was']
                    // Which scheduling columns to advance — a bidirectional reverse review passes
                    // the `*Back` triple so each direction schedules independently. Default: forward.
                    dueField?: string
                    easeField?: string
                    intervalField?: string
                }
                if (!isReviewResponse(body.response))
                    throw new AppError(
                        'EINVAL',
                        'response must be one of again | hard | good | easy',
                        400,
                    )
                // Row-based review (flashcard base): advance scheduling columns on the row.
                if (body.file != null && body.index != null) {
                    const note = await reviewRow(cfg.vault, body.file, body.index, body, ctx.appConfig.srs, refuseHiddenAt(ctx, req, body.file))
                    // hidden while the review was written: the row is not told
                    return ok((await ctx.hiddenNow(req, body.file)) ? {} : { note })
                }
                // Legacy: inline note card identified by `${notePath}::${cardIndex}::${subIndex}`.
                if (!body.id)
                    throw new AppError('EINVAL', 'missing cardId', 400)
                const notePath = body.id.split('::')[0]!
                if ((await ctx.writeRefusedFor(req))(notePath) || (await ctx.hiddenNow(req, notePath)))
                    throw new AppError('EINVAL', 'forbidden', 403)
                await applyReview(
                    cfg.vault,
                    body.id,
                    body.response,
                    todayISO(),
                    body.question,
                    ctx.appConfig.srs,
                    refuseHidden(ctx, req),
                )
                return ok()
            },
            b => b.file, // row-based reviews invalidate the base file; legacy reviews leave paths empty
        ),
    }
}
