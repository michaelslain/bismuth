import { formatEvent } from '../sse'
import { agentEvents } from '../server/agentFeeds'
import { getBismuthStatus, ensureBismuthInstalled } from '../bismuthInstall'
import { doctorApply, doctorDryRun, doctorFixOptions } from '../doctor/routes'
import {
    getUpdateStatus,
    startUpdate,
    getUpdateProgress,
    cancelUpdate,
} from '../selfUpdate'
import { submitFeedback } from '../feedback'
import { feedbackErrors, parseAppErrorReport, recordAppError } from '../appErrors'
import { ok, error, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { ownerWrite } from './ownerWrite'
import { autoUpdateOn, noticeSeconds } from '../autoUpdateSetting'
import { readSettings } from '../settings'
import { updateBusy } from '../updateBusy'
import { noteWindowSeen } from '../updateSeen'

const enc = new TextEncoder()

export default function systemRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { sse, cfg } = ctx
    return {
        'GET /version': async (_, __) => {
            return ok({ version: ctx.version })
        },

        'GET /events': (req, __) => {
            const channel = ctx.requestChannel(req)
            let subscriber: ReadableStreamDefaultController<Uint8Array>
            let heartbeat: ReturnType<typeof setInterval>
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    // an agent hears of no hidden path (server/agentFeeds.ts)
                    subscriber = channel === 'owner' ? controller : agentEvents(cfg.vault, channel, controller)
                    sse.subscribe(subscriber)
                    // Flush a byte immediately, unconditionally. Measured: a client connecting
                    // while version === 0 (nothing else to send yet — no catch-up snapshot
                    // below, no real event) received NOTHING until the next heartbeat tick, up
                    // to sseHeartbeatMs (5s default) later; this single enqueued comment is
                    // enough to make that connection resolve/flush right away instead.
                    controller.enqueue(enc.encode(`: connected\n\n`))
                    // Send initial snapshot so client knows current version without waiting for next invalidation.
                    if (ctx.version > 0) {
                        controller.enqueue(
                            enc.encode(
                                formatEvent({
                                    version: ctx.version,
                                    paths: [],
                                }),
                            ),
                        )
                    }
                    // SSE comment keeps TCP connection alive past Bun's default 10s idleTimeout.
                    const ping = enc.encode(`: keepalive\n\n`)
                    heartbeat = setInterval(() => {
                        try {
                            controller.enqueue(ping)
                        } catch {
                            // controller already closed
                        }
                    }, ctx.appConfig.server.sseHeartbeatMs)
                },
                cancel() {
                    clearInterval(heartbeat)
                    sse.unsubscribe(subscriber)
                },
            })
            return new Response(stream, {
                headers: {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-store',
                    Connection: 'keep-alive',
                },
            })
        },

        // Machine-wide bismuth CLI + MCP install (core/src/bismuthInstall.ts). Like the daemon
        // routes above: a read-only status probe + an idempotent, version-gated ensure — system
        // actions, NOT vault mutations, so they live in the READ routes. Both never throw.
        'GET /bismuth/install': async (_, __) => {
            return ok(await getBismuthStatus())
        },

        'POST /bismuth/install': ownerOnly(ctx, async () => {
            return ok(
                await ensureBismuthInstalled(process.env.BISMUTH_INSTALL_SRC),
            )
        }),

        // The doctor (core/src/doctor/). Owner-only: findings carry paths and a fix deletes files,
        // so an agent channel must never reach it. GET is a dry run over this server's vault; POST
        // applies `{ only?: string[] }` (both risks), the same call the launch toast's `fix` makes.
        'GET /doctor': ownerOnly(ctx, async () => {
            return ok(await doctorDryRun(cfg.vault))
        }),

        'POST /doctor/fix': ownerOnly(ctx, async req => {
            const opts = doctorFixOptions(await req.json().catch(() => ({})))
            if (!opts) return error('only must be an array of strings', 400)
            // a repair can rewrite or delete any vault file: noted as the person's, whatever it is
            return ok(await ownerWrite(cfg.vault, [], () => doctorApply(cfg.vault, opts)))
        }),

        // Self-update (core/src/selfUpdate.ts). Auto-detects when the source build is
        // behind origin/main; apply pulls + rebuilds + relaunches. A release build downloads and
        // installs the newest release instead of pulling. System actions (not vault
        // mutations), so READ routes. Apply returns immediately; the build runs in background.
        // `?fresh=1` skips a release build's 30-minute manifest cache.
        'GET /update/status': async req => {
            const fresh = new URL(req.url).searchParams.get('fresh') === '1'
            const status = await getUpdateStatus({ fresh })
            const stored = await readSettings(cfg.vault).catch(() => null)
            return ok({
                ...status,
                auto: autoUpdateOn(stored?.data, !!status.release),
                busy: updateBusy(),
            })
        },

        // `{ reset: true }` moves the clone's branch (its old HEAD kept on a backup branch), and
        // `{ toRelease: true }` replaces a source build with the newest release. Owner-only, a plain
        // apply included: the relaunch closes the app the person is working in, as the palette's
        // `update-app` is closed to app control (UI_CONTROL_BLOCKLIST).
        'POST /update/apply': ownerOnly(ctx, async req => {
            const body = await req.json().catch(() => ({}))
            const obj = !!body && typeof body === 'object'
            const reset = obj && body.reset === true
            const toRelease = obj && body.toRelease === true
            const notice = noticeSeconds(
                body && typeof body === 'object' ? (body as { notice?: unknown }).notice : undefined,
            )
            return ok(
                await startUpdate({ resetToUpstream: reset, toRelease, ...(notice ? { notice } : {}) }),
            )
        }),

        // `seen=1` is an app window in view: the relaunch notice waits for one (updateSeen.ts).
        'GET /update/progress': async (_, url) => {
            if (url.searchParams.get('seen') === '1') noteWindowSeen()
            return ok(getUpdateProgress())
        },

        // Stops a run in flight and answers once it has stopped (`cancelled`, or `ready` when the
        // relauncher already ran). Owner-only like apply: it ends automatic updating for the session.
        'POST /update/cancel': ownerOnly(ctx, async () => {
            return ok(await cancelUpdate())
        }),

        // Feedback to Bismuth's developer (core/src/feedback.ts): validated here, forwarded to the
        // hosted relay, emailed on from there. Owner-only — it sends text off the machine, so an
        // agent channel must never reach it; the app's send button is the owner's approval.
        'POST /feedback': ownerOnly(ctx, async req => {
            const r = await submitFeedback(await req.json().catch(() => null))
            return r.ok ? ok({ id: r.id }) : error(r.error, r.status)
        }),

        // The saved errors a feedback report can attach (core/src/appErrors.ts feedbackErrors): the
        // device's newest, without their vault. The feedback page shows them before the person
        // ticks them on. Owner-only: they come from every vault on the machine.
        'GET /feedback/errors': ownerOnly(ctx, async () => ok({ errors: feedbackErrors() })),

        // An error the window threw and nothing caught (app/src/errorReport.ts), appended to the
        // machine-wide log `bismuth errors` reads (core/src/appErrors.ts), stamped with this vault.
        // Owner-only: only the app's own window reports, so an agent cannot write into the log.
        'POST /app-errors': ownerOnly(ctx, async req => {
            const report = parseAppErrorReport(await req.json().catch(() => null))
            if (!report) return error('not an error report', 400)
            return ok(recordAppError({ ...report, vault: cfg.vault }))
        }),
    }
}
