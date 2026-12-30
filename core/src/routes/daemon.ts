import {
    daemonStatus,
    listDevices,
    setOwner,
    setCronEnabled,
    setProcessEnabled,
    runCron,
    deleteCron,
    deleteProcess,
    vaultDaemonDir,
    daemonIdentityName,
    createCronFromTemplate,
} from '../daemon'
import { viewRun } from '../daemonRuns/view'
import { undoRun, redoRun } from '../daemonRuns/undo'
import { runWritePaths } from '../daemonRuns/writePaths'
import { join } from 'node:path'
import { daemonSnapshot } from '../daemonGraph'
import { setDaemonIdentityName } from '../daemonIdentity'
import {
    readActivity,
    deleteActivityEntry,
    restoreActivityEntry,
} from '../daemonActivity'
import {
    listDaemonPages,
    resolvePage,
    replyToPage,
    markPageFailed,
    archivePage,
    createDaemonPage,
    type CreatePageInput,
} from '../daemonPages'
import { installStatus, runSetup } from '../daemonInstall'
import { pressButton, readButtonStates } from '../buttons/buttonState'
import type { PressRequest } from '../buttons/buttonTypes'
import { ok, error, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'
import { shownItems } from '../server/agentFeeds'
import { ownerWrite } from './ownerWrite'

export default function daemonRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { cfg } = ctx
    /** `items` as the caller may be told them: an agent gets none that names or quotes a hidden note. */
    const shown = async <T>(req: Request, items: T[], pathOf?: (item: T) => string): Promise<T[]> => {
        const channel = ctx.requestChannel(req)
        if (channel === 'owner') return items
        return shownItems(cfg.vault, channel, await ctx.denyEntriesAfterRead(req), items, pathOf)
    }
    /** The daemon's name, or the stock word where the name is not one the caller may be told. */
    const shownName = async (req: Request): Promise<string> =>
        (await shown(req, [daemonIdentityName(cfg.vault)], () => '.daemon/identity.md'))[0] ?? 'daemon'
    return {
        // Daemon supervision. These read the shared machine-identity state files under the
        // daemon machine dir (BISMUTH_DAEMON_DIR, default ~/.bismuth/daemon) that the daemon
        // authors; vault-independent, so they live here regardless of cfg.vault.
        'GET /daemon/status': async (req, __) => {
            // Augmented with THIS vault's daemon identity name (identity.md frontmatter) — the chat
            // surface presents as the daemon, so the client needs its name alongside liveness.
            return ok({
                ...daemonStatus(),
                name: await shownName(req),
            })
        },

        // Rename THIS vault's daemon: `name:` in .daemon/identity.md, created as the stock seed when
        // the daemon has not seeded it yet (the first-run intro names the daemon before its first
        // brain-start). A daemon file, not a vault note, so a READ route like the toggles below, and
        // owner-gated like them.
        'POST /daemon/name': ownerOnly(ctx, async req => {
            const { name } = (await req.json()) as { name?: unknown }
            if (typeof name !== 'string' || !name.trim())
                return error('name must be a non-empty string', 400)
            return ok({
                name: await ownerWrite(cfg.vault, ['.daemon/identity.md'], () =>
                    setDaemonIdentityName(
                        join(vaultDaemonDir(cfg.vault), 'identity.md'),
                        name,
                    ),
                ),
            })
        }),

        'GET /daemon/devices': async (_, __) => {
            return ok(listDevices())
        },

        // The daemon's crons + background services for THIS vault, read straight from the
        // vault's `.daemon` dir (never throws → empty lists). Liveness is machine-level. Polled
        // by the crons and services pages.
        'GET /daemon/snapshot': async (req, __) => {
            const snapshot = daemonSnapshot(
                vaultDaemonDir(cfg.vault),
                daemonIdentityName(cfg.vault),
            )
            if (ctx.requestChannel(req) === 'owner') return ok(snapshot)
            const name = await shownName(req)
            const [blurb = ''] = await shown(req, [snapshot.identity.blurb])
            return ok({
                ...snapshot,
                daemon: { ...snapshot.daemon, label: name },
                identity: { name, blurb },
                crons: await shown(req, snapshot.crons, c => `.daemon/crons/${c.file}.md`),
                processes: await shown(req, snapshot.processes, p => `.daemon/processes/${p.file}.md`),
            })
        },

        // The daemon's activity log for THIS vault: cron outcomes, process lifecycle, brain starts,
        // newest first. A plain read of <vault>/.daemon/logs — never throws, degrades to [] when the
        // daemon has never run here. This is what lets a chat session answer "what have you been
        // doing?" with evidence instead of a guess.
        'GET /daemon/logs': async (req, url) => {
            const limitParam = url.searchParams.get('limit')
            const events = readActivity(vaultDaemonDir(cfg.vault), {
                limit: limitParam ? Number(limitParam) : undefined,
                kind: url.searchParams.get('kind') ?? undefined,
                name: url.searchParams.get('name') ?? undefined,
                since: url.searchParams.get('since') ?? undefined,
            })
            return ok(await shown(req, events))
        },

        // Daemon install/setup, bridged to the bundled daemon binary's CLI surface
        // (core/src/daemonInstall.ts → `bismuth-daemon --status` / `--ensure-installed`).
        // Read-only install probe + a one-shot setup action — both system actions,
        // NOT vault mutations, so they live in the READ routes (like POST /open-folder),
        // never through mutatingHandler. installStatus() never throws; runSetup() is
        // adopt-only (it does nothing when the daemon is already installed/running).
        'GET /daemon/install': async (_, __) => {
            return ok(await installStatus())
        },

        'POST /daemon/setup': ownerOnly(ctx, async () => {
            return ok(await runSetup())
        }),

        // The daemon ships as a bundled binary that updates WITH the app (no git pull / self-
        // update path anymore), so "update" just re-runs the idempotent, adopt-only install to
        // (re-)register the launchd/systemd service. System action, not a vault mutation → READ
        // routes. Idempotent (adopts an already-installed/running daemon).
        'POST /daemon/update': ownerOnly(ctx, async () => {
            return ok(await runSetup())
        }),

        // Daemon supervision WRITES: enable/disable a cron or process (edits the `enabled`
        // frontmatter in the shared <home>/{crons,processes}/<name>.md), run a cron on command
        // (drops a trigger file the daemon polls). These mutate the daemon's shared files, NOT
        // the vault — so, like POST /daemon/setup and the /relay/* hooks, they live in the READ
        // routes (no vault-cache invalidation; the frontend re-polls /daemon/snapshot). Unknown name →
        // setCronEnabled/runCron throw AppError ("ENOENT") → 404 via the dispatch catch.
        // Owner-gated, all five of them (these three plus the two deletes below): CORS is `*`,
        // so any local page could otherwise flip/run/delete a service or cron. There is no create
        // route: crons and services are created by the daemon in chat, through the headless
        // `bismuth daemon cron|process create` CLI (core's createCron/createProcess). The
        // daemon itself never calls these routes — it acts on its own files directly and,
        // for anything vault-facing, through the headless CLI — so gating loses it nothing.
        'POST /daemon/cron/toggle': ownerOnly(ctx, async req => {
            const { name, enabled } = (await req.json()) as {
                name?: string
                enabled?: boolean
            }
            if (
                typeof name !== 'string' ||
                !name ||
                typeof enabled !== 'boolean'
            )
                return error('missing name/enabled', 400)
            await ownerWrite(cfg.vault, ['.daemon/crons'], () =>
                setCronEnabled(name, enabled, vaultDaemonDir(cfg.vault)),
            )
            return ok({ ok: true })
        }),

        'POST /daemon/cron/run': ownerOnly(ctx, async req => {
            const { name } = (await req.json()) as { name?: string }
            if (!name) return error('missing name', 400)
            runCron(name, vaultDaemonDir(cfg.vault))
            return ok({ ok: true })
        }),

        'POST /daemon/process/toggle': ownerOnly(ctx, async req => {
            const { name, enabled } = (await req.json()) as {
                name?: string
                enabled?: boolean
            }
            if (
                typeof name !== 'string' ||
                !name ||
                typeof enabled !== 'boolean'
            )
                return error('missing name/enabled', 400)
            await ownerWrite(cfg.vault, ['.daemon/processes'], () =>
                setProcessEnabled(name, enabled, vaultDaemonDir(cfg.vault)),
            )
            return ok({ ok: true })
        }),

        // Delete a cron/process definition. Response `{ ok: true }`. Unknown name → 404; a
        // running cron → 409 (EBUSY) via the dispatch catch, same as the routes above.
        'POST /daemon/cron/delete': ownerOnly(ctx, async req => {
            const { name } = (await req.json()) as { name?: string }
            if (typeof name !== 'string' || !name)
                return error('missing name', 400)
            await ownerWrite(cfg.vault, ['.daemon/crons'], () =>
                deleteCron(name, vaultDaemonDir(cfg.vault)),
            )
            return ok({ ok: true })
        }),

        // One event out of the activity log (the log page's `x` on a row). The body names
        // the event's day file and its identifying fields; the reply carries the removed `line` for
        // the undo. 404 when no line matches.
        'POST /daemon/logs/delete': ownerOnly(ctx, async req => {
            const b = (await req.json()) as Record<string, unknown>
            const str = (k: string) =>
                typeof b[k] === 'string' ? (b[k] as string) : ''
            if (!str('file') || !str('ts') || !str('kind') || !str('event'))
                return error('missing file, ts, kind or event', 400)
            const removed = deleteActivityEntry(vaultDaemonDir(cfg.vault), {
                file: str('file'),
                ts: str('ts'),
                kind: str('kind'),
                name: str('name'),
                event: str('event'),
                outcome: str('outcome') || undefined,
            })
            return removed === null
                ? error('no such log entry', 404)
                : ok({ ok: true, line: removed })
        }),

        // The undo of `POST /daemon/logs/delete`: the removed `line` goes back into its day `file`
        // in time order. 400 when the line is not an event or the file name is not a day file.
        'POST /daemon/logs/restore': ownerOnly(ctx, async req => {
            const b = (await req.json()) as { file?: unknown; line?: unknown }
            if (typeof b.file !== 'string' || typeof b.line !== 'string')
                return error('missing file or line', 400)
            return restoreActivityEntry(vaultDaemonDir(cfg.vault), b.file, b.line)
                ? ok({ ok: true })
                : error('not a log entry', 400)
        }),

        // One daemon run's changes as the log shows them (RunView). Owner-only: it carries file
        // contents as diffs. 400 without an id, 404 for an unknown one.
        'GET /daemon/run': ownerOnly(ctx, async (_, url) => {
            const id = url.searchParams.get('id')
            if (!id) return error('missing id', 400)
            const view = await viewRun(cfg.vault, id)
            return view ? ok(view) : error('no such run', 404)
        }),

        // Add one of the built-in cron templates, switched on (createCronFromTemplate). Writes only
        // the daemon's own crons folder, like the cron toggles above, so it rides the READ table.
        'POST /daemon/cron/template': ownerOnly(ctx, async req => {
            const { id } = (await req.json()) as { id?: unknown }
            if (typeof id !== 'string' || !id) return error('missing id', 400)
            return ok(
                await ownerWrite(cfg.vault, ['.daemon/crons'], () =>
                    createCronFromTemplate(id, vaultDaemonDir(cfg.vault)),
                ),
            )
        }),

        'POST /daemon/process/delete': ownerOnly(ctx, async req => {
            const { name } = (await req.json()) as { name?: string }
            if (typeof name !== 'string' || !name)
                return error('missing name', 400)
            await ownerWrite(cfg.vault, ['.daemon/processes'], () =>
                deleteProcess(name, vaultDaemonDir(cfg.vault)),
            )
            return ok({ ok: true })
        }),

        // The daemon "inbox": pages the daemon authored under .daemon/pages/*.md asking the user to
        // approve/dismiss an action (see core/src/daemonPages.ts). Read-only despite the GC side
        // effect (deleting long-resolved pages is an implementation detail of "list", not a vault
        // mutation the frontend needs to react to specially), so it lives in the READ table like the
        // other /daemon/* routes above — the frontend just polls it.
        'GET /daemon/pages': async (req, __) => {
            // ctx.appConfig.daemon.inboxRetentionDays mirrors the settings-schema default (see
            // schema/settingsSchema.ts's daemon.inboxRetentionDays) when settings.yaml hasn't loaded yet.
            const pages = listDaemonPages(
                cfg.vault,
                ctx.appConfig.daemon?.inboxRetentionDays ?? 7,
            )
            return ok(await shown(req, pages, p => p.path))
        },

        // Resolve a pressed action: approve (has a `prompt`) writes the sidecar to "working" and
        // drops a trigger the daemon's processPageTriggers polls; dismiss (no `prompt`) resolves
        // entirely here. NOT a vault mutation (the page .md itself is untouched — only its sidecar
        // under .daemon/pages/.state/ changes), so, like /daemon/cron/toggle, it lives in the READ
        // table — no cache-invalidate; the frontend re-polls GET /daemon/pages.
        'POST /daemon/pages/resolve': ownerOnly(ctx, async req => {
            const { path, actionId } = (await req.json()) as {
                path?: string
                actionId?: string
            }
            if (!path || !actionId) return error('missing path/actionId', 400)
            return ok(resolvePage(cfg.vault, path, actionId, { byPerson: true }))
        }),

        // Answer a page in plain words (replyToPage): the daemon reads the reply on its next
        // trigger poll and presses the button it means, or asks a question back. Same READ-table
        // reasoning as /resolve above.
        'POST /daemon/pages/reply': ownerOnly(ctx, async req => {
            const { path, text } = (await req.json()) as {
                path?: string
                text?: string
            }
            if (!path || !text) return error('missing path/text', 400)
            return ok(replyToPage(cfg.vault, path, text, 'app'))
        }),

        // Press a ```button fence's prompt button: core validates it, writes the sidecar to
        // "working" and drops the trigger the daemon's processButtonTriggers polls
        // (core/src/buttons/buttonState.ts). Refusals are a 200 `{ ok: false, reason }`. Owner-gated:
        // CORS is `*`, and a press runs a daemon prompt. Like /daemon/pages/resolve it writes only
        // under .daemon, so it rides the READ table.
        'POST /buttons/press': ownerOnly(ctx, async req => {
            const b = (await req.json()) as Partial<PressRequest> | null
            const host = b?.host
            const validHost =
                host &&
                ((host.kind === 'note' &&
                    typeof host.path === 'string' &&
                    host.path) ||
                    (host.kind === 'chat' &&
                        typeof host.chatId === 'string' &&
                        host.chatId))
            if (
                !validHost ||
                typeof b?.body !== 'string' ||
                !Number.isInteger(b.index)
            )
                return error('missing host/body/index', 400)
            return ok(
                pressButton(cfg.vault, {
                    host: host!,
                    body: b.body,
                    index: b.index!,
                }),
            )
        }),

        // The stored states of buttons by key (`{ [key]: ButtonState }`; idle keys are absent).
        // A read, polled by the button rows. Owner-gated: it returns prompts and daemon results.
        'POST /buttons/states': ownerOnly(ctx, async req => {
            const { keys } = (await req.json()) as { keys?: unknown }
            if (
                !Array.isArray(keys) ||
                !keys.every(k => typeof k === 'string')
            )
                return error('missing keys', 400)
            return ok(readButtonStates(cfg.vault, keys as string[]))
        }),

        // Belt-and-suspenders client escape hatch (plan §5): force the sidecar to "failed" with no
        // daemon involvement, for a page stuck "working" implausibly long (the daemon process died
        // mid-run). Same READ-table reasoning as the route above.
        'POST /daemon/pages/mark-failed': ownerOnly(ctx, async req => {
            const { path } = (await req.json()) as { path?: string }
            if (!path) return error('missing path', 400)
            markPageFailed(cfg.vault, path)
            return ok({ ok: true })
        }),

        // Archive a page from the inbox page = delete the page + its sidecar outright
        // (archivePage). Structural, but the watcher already bumps `tree` for a .daemon/pages
        // change (DAEMON_PAGE_RE) and the frontend re-polls, so it rides the READ table like the
        // routes above. Owner-gated: CORS is `*`, so any local page could otherwise delete it.
        'POST /daemon/pages/archive': ownerOnly(ctx, async req => {
            const { path } = (await req.json()) as { path?: string }
            if (typeof path !== 'string' || !path)
                return error('missing path', 400)
            archivePage(cfg.vault, path)
            return ok({ ok: true })
        }),
    }
}

export function daemonMutatingRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { mutatingHandler, cfg } = ctx
    return {
        // Author a daemon inbox page with validated frontmatter (core/src/daemonPages.ts's
        // createDaemonPage). A genuine vault write (the page .md lands under .daemon/pages/ and shows in
        // the sidebar), so — unlike the /daemon/pages/{resolve,mark-failed} sidecar writes in the READ
        // table — this is a MUTATION: `pathOf` returns the new page path so classifyVault (DAEMON_PAGE_RE)
        // marks the tree dirty and the inbox refreshes. Owner only: an agent makes a page with
        // `bismuth page create`, which calls createDaemonPage itself, as the daemon's own code does.
        'POST /daemon/pages': ownerOnly(ctx, mutatingHandler(
            async req => {
                const body = (await req.json()) as CreatePageInput
                return ok(createDaemonPage(cfg.vault, body))
            },
            b =>
                typeof b?.slug === 'string' && b.slug
                    ? `.daemon/pages/${b.slug}.md`
                    : undefined,
        )),

        // Put back (undo) or bring back (redo) a daemon run's files. Owner-only. Every path the run
        // can write is marked self-written, invalidated once and noted as the person's own write, so
        // a daemon run recording at the same time never counts the put back as its own change.
        // 404 unknown run, 409 nothing to undo/redo or a live run, as undoRun/redoRun throw.
        ...Object.fromEntries(
            (['undo', 'redo'] as const).map(verb => [
                `POST /daemon/run/${verb}`,
                ownerOnly(ctx, async (req, url, c) => {
                    let id: unknown
                    try {
                        id = ((await req.clone().json()) as { id?: unknown })?.id
                    } catch {
                        /* not JSON: the 400 below */
                    }
                    if (typeof id !== 'string' || !id)
                        return error('missing id', 400)
                    const paths = await runWritePaths(cfg.vault, id)
                    return mutatingHandler(
                        async () =>
                            ok(
                                await (verb === 'undo' ? undoRun : redoRun)(
                                    cfg.vault,
                                    id as string,
                                ),
                            ),
                        () => paths,
                        undefined,
                        // it may leave some of them as they are
                        { notesOwn: true },
                    )(req, url, c)
                }),
            ]),
        ),

        // Claim a device as the daemon owner: write owner.json (byte-compatible
        // with what the daemon reads). owner.json lives outside the vault, so there's
        // nothing in the graph/tree caches to invalidate — pass a stable constant scope
        // (no vault path) so the mutating handler's path-derived invalidation is a no-op.
        'POST /daemon/owner': ownerOnly(ctx, mutatingHandler(
            async req => {
                const { deviceId } = (await req.json()) as {
                    deviceId?: unknown
                }
                if (typeof deviceId !== 'string' || deviceId.length === 0) {
                    return error('missing deviceId', 400)
                }
                try {
                    return ok(setOwner(deviceId))
                } catch (e) {
                    // setOwner throws when deviceId isn't a known, heartbeating device.
                    return error((e as Error).message, 400)
                }
            },
            () => '::daemon-owner',
        )),
    }
}
