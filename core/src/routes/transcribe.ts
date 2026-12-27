import { AppError } from '../error'
import { companionPathFor } from '../fileKinds'
import {
    transcriptLines,
    markTranscript,
    approveTranscriptCheck,
    editCompanion,
    transcribe,
    checkPageFile,
    readStoredTranscript,
    type ApproveCheckRequest,
    type MarkRequest,
    type TranscribeRequest,
} from '../transcribe'
import { writeTranscriptPage } from '../transcript'
import { pdfPageCount, rewritePdfPages, type PageSource, type WithPdf } from '../pdfPages'
import { inkSidecarFor, isPdfPath } from '../fileKinds'
import { markerStatus, startMarkerSetup } from '../markerSetup'
import {
    cancelTranscribeJob,
    decideTranscribeMath,
    isOfFileNow,
    runningTranscribeJobs,
    startTranscribeJob,
    transcribeJobState,
} from '../transcribeJob'
import type { TerminalTranscriptionReport, TranscribeJobRequest } from '../transcribeJobTypes'
import { reportTerminalTranscription, terminalTranscriptions } from '../terminalTranscriptions'
import { error, ok, requireQueryParam, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { MERGE_METHODS, type MergeMethod } from '../pdfMergePlan'
import { endMergeRun, mergeRunProgress, startMergeRun, stopMergeRun } from '../pdfMergeRuns'

/** Both page file and its companion must be visible to the caller; a hidden one reads as forbidden. */
async function visible(ctx: RouteContext, req: Request, file: string): Promise<boolean> {
    return !(await ctx.hiddenNow(req, [file, companionPathFor(file)]))
}

/** `visible`, for the job of a file: moved or deleted while its job runs, nothing on the disk says any more
 *  whether it was hidden, so the job is the app's alone. */
const jobVisible = async (ctx: RouteContext, req: Request, file: string): Promise<boolean> =>
    (await visible(ctx, req, file)) && !(transcribeJobState(file) && (await ctx.hiddenNow(req, file, true)))

/** Whether the person asks, not an agent: an agent's answer is only ever about the file at the path now. */
const asUser = (ctx: RouteContext, req: Request): boolean => ctx.requestChannel(req) === 'owner'

// Reading a transcript is a plain read: the companion holds it.
export default function transcribeRoutes(ctx: RouteContext): Record<string, Handler> {
    return {
        // Whether Marker (the local math reader) is installed, and its install job. Owner only: the
        // install runs programs on this machine.
        'GET /transcribe/setup': ownerOnly(ctx, async () => {
            return ok(markerStatus())
        }),
        // Install Marker in the background (markerSetup.ts) and answer the job's state at once; the
        // app polls GET. Nothing in the vault changes, so this is not a mutating handler.
        'POST /transcribe/setup': ownerOnly(ctx, async () => {
            return ok(startMarkerSetup())
        }),
        'GET /transcript': async (req, url) => {
            const file = requireQueryParam(url, 'file')
            checkPageFile(file)
            if (!(await visible(ctx, req, file))) return error('forbidden', 403)
            const transcript = await readStoredTranscript(ctx.cfg.vault, file)
            // its text is the companion's; with none there, nothing was read
            const read = transcript.pages.length > 0
            if (!(await visible(ctx, req, file)) || (read && (await ctx.hiddenNow(req, companionPathFor(file), true)))) return error('forbidden', 403)
            return ok(transcript)
        },
        // The file's current or last transcription job; null when this server run has none.
        'GET /transcribe/job': async (req, url) => {
            const file = requireQueryParam(url, 'file')
            checkPageFile(file)
            if (!(await jobVisible(ctx, req, file))) return error('forbidden', 403)
            return ok(transcribeJobState(file, asUser(ctx, req)))
        },
        // Every transcription running now, whichever window or terminal started it, for the app's list of
        // what is running.
        'GET /transcribe/jobs': async req => {
            const all = [...runningTranscribeJobs(), ...terminalTranscriptions()].sort((a, b) => a.state.startedAt - b.state.startedAt)
            if (asUser(ctx, req)) return ok(all.map(t => t.state))
            const seen = await Promise.all(
                all.map(async t => (await visible(ctx, req, t.state.file)) && !(await ctx.hiddenNow(req, t.state.file, true))),
            )
            // asked last: a file put at a hidden one's path meanwhile is visible, and is not the one being read
            return ok(all.filter((t, i) => seen[i] && isOfFileNow(t)).map(t => t.state))
        },
        // A `bismuth transcribe` in a terminal says how far it is. Owner only: it is what the app shows the
        // person as running. A new one tells every window to look at the list; the vault has not changed.
        'POST /transcribe/running': ownerOnly(ctx, async req => {
            try {
                if (reportTerminalTranscription(ctx.cfg.vault, (await req.json()) as TerminalTranscriptionReport))
                    ctx.sse.publish({ version: ctx.version, running: true })
                return ok({ ok: true })
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                throw e
            }
        }),
        // Line boxes are recognised on demand and stored nowhere, so this POST is a read.
        'POST /transcript/lines': async req => {
            const body = (await req.json()) as { file: string; pages?: number[] }
            try {
                checkPageFile(body.file)
                if (!(await visible(ctx, req, body.file))) return error('forbidden', 403)
                const lines = await transcriptLines(ctx.cfg.vault, body)
                if (await ctx.hiddenNow(req, body.file, true)) return error('forbidden', 403)
                return ok(lines)
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                throw e
            }
        },
        // Which pages a newer version of a pdf keeps, updates and adds. Writes nothing: the app shows
        // the plan in the page sorter and saves it through POST /pdf/pages. With an `id`, how far the
        // plan is can be read and the plan stopped by that id while it runs.
        'POST /pdf/merge/plan': async req => {
            const body = (await req.json()) as { file: string; with: WithPdf; id?: unknown; method?: unknown }
            const id = typeof body.id === 'string' && body.id ? body.id : undefined
            try {
                if (typeof body.file !== 'string' || !isPdfPath(body.file)) return error('file must be a pdf', 400)
                if (body.method !== undefined && !(MERGE_METHODS as readonly unknown[]).includes(body.method))
                    return error('method must be algorithm or ai', 400)
                if (!(await visible(ctx, req, body.file))) return error('forbidden', 403)
                const other = (body.with as { file?: unknown } | undefined)?.file
                if (typeof other === 'string' && !(await visible(ctx, req, other))) return error('forbidden', 403)
                const { planPdfMerge } = await import('../pdfMerge')
                return ok(
                    await planPdfMerge(ctx.cfg.vault, body.file, body.with, {
                        ...(id ? startMergeRun(id) : {}),
                        ...(body.method ? { method: body.method as MergeMethod } : {}),
                    }),
                )
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                throw e
            } finally {
                if (id) endMergeRun(id)
            }
        },
        'POST /pdf/merge/progress': async req => {
            const body = (await req.json()) as { id?: unknown }
            if (typeof body.id !== 'string') return error('id must be a string', 400)
            return ok(mergeRunProgress(body.id))
        },
        // Stopping writes nothing: the plan was going to be shown, never saved, so it simply ends.
        'POST /pdf/merge/stop': async req => {
            const body = (await req.json()) as { id?: unknown }
            if (typeof body.id !== 'string') return error('id must be a string', 400)
            stopMergeRun(body.id)
            return ok({ ok: true })
        },
    }
}

// Transcribing writes the companion note, so it takes the mutating table (self-write mark +
// invalidate). The engines are reached from transcribe by dynamic import() only: the iPad's
// in-process core has no child_process and answers 503 VISION_UNAVAILABLE.
export function transcribeMutatingRoutes(ctx: RouteContext): Record<string, Handler> {
    return {
        'POST /transcribe': ctx.mutatingHandler(
            async req => {
                const body = (await req.json()) as TranscribeRequest
                try {
                    checkPageFile(body.file)
                    if (!(await visible(ctx, req, body.file))) return error('forbidden', 403)
                    return ok(await transcribe(ctx.cfg.vault, body, { mark: ctx.markSelfWritten }))
                } catch (e) {
                    if (e instanceof AppError) return error(e.message, e.statusCode)
                    throw e
                }
            },
            body => (typeof body?.file === 'string' ? companionPathFor(body.file) : undefined),
        ),
        // Transcribe in the background and answer the job at once; the pages land in the companion
        // as they finish (transcribeJob.ts). A start while the file's job runs joins it.
        // Not a mutatingHandler: the handler answers before any page is written, so a mark or an
        // invalidate here would fire on an unchanged file. Each page write reaches the watcher like any
        // external write and refreshes the caches and SSE clients.
        'POST /transcribe/job': async req => {
            const body = (await req.json()) as TranscribeJobRequest
            try {
                checkPageFile(body.file)
                if (!(await jobVisible(ctx, req, body.file))) return error('forbidden', 403)
                if ((await ctx.writeRefusedFor(req))(companionPathFor(body.file))) return error('forbidden', 403)
                return ok(startTranscribeJob(ctx.cfg.vault, body, { asUser: asUser(ctx, req) }))
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                throw e
            }
        },
        'POST /transcribe/job/cancel': ctx.mutatingHandler(
            async req => {
                const body = (await req.json()) as { file: string }
                try {
                    checkPageFile(body.file)
                    if (!(await jobVisible(ctx, req, body.file))) return error('forbidden', 403)
                    const job = cancelTranscribeJob(body.file, asUser(ctx, req))
                    return job ? ok(job) : error('no transcription job for this file', 404)
                } catch (e) {
                    if (e instanceof AppError) return error(e.message, e.statusCode)
                    throw e
                }
            },
            body => (typeof body?.file === 'string' ? companionPathFor(body.file) : undefined),
        ),
        'POST /transcribe/job/math': ctx.mutatingHandler(
            async req => {
                const body = (await req.json()) as { file: string; choice: 'careful' | 'fast' | 'ai' }
                try {
                    checkPageFile(body.file)
                    if (!(await jobVisible(ctx, req, body.file))) return error('forbidden', 403)
                    const job = decideTranscribeMath(body.file, body.choice, asUser(ctx, req))
                    return job ? ok(job) : error('no transcription job for this file', 404)
                } catch (e) {
                    if (e instanceof AppError) return error(e.message, e.statusCode)
                    throw e
                }
            },
            body => (typeof body?.file === 'string' ? companionPathFor(body.file) : undefined),
        ),
        'POST /transcript/mark': ctx.mutatingHandler(
            async req => {
                const body = (await req.json()) as MarkRequest
                try {
                    checkPageFile(body.file)
                    if (!(await visible(ctx, req, body.file))) return error('forbidden', 403)
                    return ok(await markTranscript(ctx.cfg.vault, body, { mark: ctx.markSelfWritten }))
                } catch (e) {
                    if (e instanceof AppError) return error(e.message, e.statusCode)
                    throw e
                }
            },
            body => (typeof body?.file === 'string' ? companionPathFor(body.file) : undefined),
        ),
        // A reader approves a line flagged for review: the check goes, the text stays.
        'POST /transcript/check': ctx.mutatingHandler(
            async req => {
                const body = (await req.json()) as ApproveCheckRequest
                try {
                    checkPageFile(body.file)
                    if (!(await visible(ctx, req, body.file))) return error('forbidden', 403)
                    return ok(await approveTranscriptCheck(ctx.cfg.vault, body, { mark: ctx.markSelfWritten }))
                } catch (e) {
                    if (e instanceof AppError) return error(e.message, e.statusCode)
                    throw e
                }
            },
            body => (typeof body?.file === 'string' ? companionPathFor(body.file) : undefined),
        ),
        // Edit one page's transcript by hand: the text is kept as written, nothing is restamped. With
        // `arranged` (from GET /transcript), refused once the pdf's pages were rearranged.
        'POST /transcript/page': ctx.mutatingHandler(
            async req => {
                const body = (await req.json()) as { file: string; page: number; text: string; arranged?: string | null }
                try {
                    const kind = checkPageFile(body.file)
                    if (!(await visible(ctx, req, body.file))) return error('forbidden', 403)
                    if (!Number.isInteger(body.page) || body.page < 1)
                        return error('page must be a positive integer', 400)
                    if (typeof body.text !== 'string') return error('text must be a string', 400)
                    const companion = companionPathFor(body.file)
                    const write = () =>
                        writeTranscriptPage(ctx.cfg.vault, companion, body.page, body.text, kind, { mark: ctx.markSelfWritten })
                    await editCompanion(ctx.cfg.vault, body.file, write, body.arranged)
                    return ok({ ok: true })
                } catch (e) {
                    if (e instanceof AppError) return error(e.message, e.statusCode)
                    throw e
                }
            },
            body => (typeof body?.file === 'string' ? companionPathFor(body.file) : undefined),
        ),
        // How many pages a pdf has and what they are (`of`), which POST /pdf/pages takes as `expect`.
        'GET /pdf/pages': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            if (!isPdfPath(path)) return error('path must be a pdf', 400)
            if (!(await visible(ctx, req, path))) return error('forbidden', 403)
            try {
                return ok(await pdfPageCount(ctx.cfg.vault, path))
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                throw e
            }
        },
        // Rewrite a pdf's pages (keep, move, delete, insert images / pdfs / blanks); ink, highlights
        // and transcript follow their page. Every file the order pulls pages from must be visible too.
        'POST /pdf/pages': ctx.mutatingHandler(
            async req => {
                const body = (await req.json()) as { file: string; order: PageSource[]; with?: WithPdf; expect?: unknown }
                try {
                    if (typeof body.file !== 'string' || !isPdfPath(body.file)) return error('file must be a pdf', 400)
                    if (!(await visible(ctx, req, body.file))) return error('forbidden', 403)
                    if (!Array.isArray(body.order)) return error('order must be a list', 400)
                    if (body.expect !== undefined && typeof body.expect !== 'string') return error('expect must be a string', 400)
                    const sources = [...body.order, body.with].map(e => (e as { file?: unknown } | undefined)?.file)
                    if (await ctx.hiddenNow(req, sources.filter(f => typeof f === 'string'))) return error('forbidden', 403)
                    return ok(
                        await rewritePdfPages(ctx.cfg.vault, body.file, body.order, { mark: ctx.markSelfWritten, with: body.with, expect: body.expect }),
                    )
                } catch (e) {
                    if (e instanceof AppError) return error(e.message, e.statusCode)
                    throw e
                }
            },
            body =>
                typeof body?.file === 'string'
                    ? [body.file, inkSidecarFor(body.file), companionPathFor(body.file)]
                    : undefined,
        ),
    }
}
