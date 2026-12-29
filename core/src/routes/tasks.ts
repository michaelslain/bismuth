import { listMarkdown, readNote, writeNote } from '../files'
import { getFileAccess } from '../fileAccess'
import { AppError } from '../error'
import {
    collectVaultTasks,
    applyTaskToggle,
    setTaskLineDate,
    archiveResolvedTasks,
} from '../tasks'
import { appendTaskLine, resolveTaskFilePath } from '../taskCreate'
import { checkTaskLine, updateTaskLineFields, removeTaskItem } from '../taskEdit'
import type { TaskPatch } from '../taskEdit'
import { todayISO } from '../dates'
import { checkHoldKept, HOLD_LOST, holdNote, noteLockName, vaultRelative } from '../noteWriteLock'
import { readIfThere, readSettled } from '../noteEdits'
import { requireInSnapshot, snapshotBeforeArchive } from '../snapshotGuard'
import { filterByPath } from '../visibilityFilter'
import { ok, type Handler, type RouteContext } from './context'

export default function tasksRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { denyEntriesForRequest, denyEntriesAfterRead, cfg } = ctx
    return {
        'GET /tasks': async (req, __) => {
            const tasks = await collectVaultTasks(cfg.vault)
            const denyEntries = await denyEntriesAfterRead(req)
            return ok(filterByPath(tasks, denyEntries, t => t.path))
        },

        // What the boot-time task-syntax migration did, for the app to toast once on mount.
        // A read, not a mutation — the rewrite already happened at boot. `ran: null` means
        // the pass is still walking the vault, which the frontend treats as "ask again in a
        // moment" rather than "nothing happened".
        //
        // Deny-filtered like every other content read: `flagged` carries a note's actual line
        // text and `files`/`skipped` their paths, so an AI-visibility-restricted note would
        // otherwise leak through a route that only means to report counts. `changed` is
        // re-summed from the filtered files rather than passed through, because the total
        // otherwise tells a denied caller how many converted lines live in notes it cannot
        // see — and because the app renders it beside `files.length`, which IS per-channel.
        // Migration runs regardless of visibility; this only decides who is TOLD.
        'GET /tasks/migration': async req => {
            if (!ctx.taskMigration) return ok({ ran: null })
            const denyEntries = await denyEntriesForRequest(req)
            const files = filterByPath(
                ctx.taskMigration.files,
                denyEntries,
                f => f.file,
            )
            return ok({
                ...ctx.taskMigration,
                files,
                changed: files.reduce((n, f) => n + f.changed, 0),
                flagged: filterByPath(
                    ctx.taskMigration.flagged,
                    denyEntries,
                    f => f.file,
                ),
                skipped: filterByPath(
                    ctx.taskMigration.skipped,
                    denyEntries,
                    f => f.file,
                ),
            })
        },
    }
}

export function tasksMutatingRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { mutatingHandler, cfg, writeRefusedFor } = ctx
    // Every route that names a task by its `line` takes `raw`, what the line reads: the write is refused when
    // it reads something else by now (`checkTaskLine`).
    /** The note a task is written in, for a caller that holds it. An agent it was hidden from while the request
     *  waited is refused, before the answer could tell what its lines read. */
    const readTaskNote = async (req: Request, path: string, line: number, raw: string | undefined) => {
        const content = await readNote(cfg.vault, path)
        if (await ctx.hiddenNow(req, path, content)) throw new AppError('EINVAL', 'forbidden', 403)
        return checkTaskLine(content, line, raw)
    }
    /** Whether the caller may not change a note, as it is on the disk now; `read` is its text, where it is at hand. */
    const refusedNow = (req: Request) => async (path: string, read?: string) =>
        (await writeRefusedFor(req, ctx.denyEntriesAfterRead))(path) || ctx.hiddenNow(req, path, read)
    /** Rewrite one line of a note, read and written under the note's hold. */
    const editTaskLine = (req: Request, path: string, line: number, raw: string | undefined, transform: (text: string) => string) =>
        holdNote(cfg.vault, path, async () => {
            const content = await readTaskNote(req, path, line, raw)
            const eol = content.includes('\r\n') ? '\r\n' : '\n'
            const lines = content.split(/\r?\n/)
            if (line < 0 || line >= lines.length) {
                throw new AppError('EINVAL', 'line out of range', 400)
            }
            lines[line] = transform(lines[line])
            await writeNote(cfg.vault, path, lines.join(eol))
        })
    return {
        'POST /tasks/toggle': mutatingHandler(
            async req => {
                const { path, line, raw, status } = (await req.json()) as {
                    path: string
                    line: number
                    raw?: string
                    status?: string
                }
                // Read and written under the note's hold, so a jot appended meanwhile is kept.
                await holdNote(cfg.vault, path, async () => {
                    const content = await readTaskNote(req, path, line, raw)
                    // An explicit `status` (the right-click status menu) sets that exact box char;
                    // otherwise it's the plain binary toggle (checkbox click). Resolved tasks sink
                    // to the bottom of their list, matching the card view's grouping.
                    await writeNote(
                        cfg.vault,
                        path,
                        applyTaskToggle(content, line, status, todayISO()),
                    )
                })
                return ok()
            },
            b => b.path,
        ),

        // Calendar drag-to-reschedule: rewrite the ONE date field that placed the task
        // (`scheduled` or `due` — never both) to a new ISO date. Always writes the bracket
        // form, same as toggling — see setTaskLineDate.
        'POST /tasks/reschedule': mutatingHandler(
            async req => {
                const { path, line, raw, field, date } = (await req.json()) as {
                    path: string
                    line: number
                    raw?: string
                    field: 'due' | 'scheduled' | 'start'
                    date: string
                }
                await editTaskLine(req, path, line, raw, text => setTaskLineDate(text, field, date))
                return ok()
            },
            b => b.path,
        ),

        // Edit a task's description and/or due/scheduled/start/priority fields in place —
        // the UI counterpart to hand-editing the line. `patch` keys set to `null` clear that
        // field; an absent key leaves it untouched. See updateTaskLineFields (taskEdit.ts).
        'POST /tasks/update': mutatingHandler(
            async req => {
                const { path, line, raw, patch } = (await req.json()) as {
                    path: string
                    line: number
                    raw?: string
                    patch: TaskPatch
                }
                await editTaskLine(req, path, line, raw, text => updateTaskLineFields(text, patch))
                return ok()
            },
            b => b.path,
        ),

        // Delete a task LINE's whole block (the line plus any deeper-indented sub-tasks /
        // wrapped continuation) from the note. See removeTaskItem (taskEdit.ts).
        'POST /tasks/delete': mutatingHandler(
            async req => {
                const { path, line, raw } = (await req.json()) as {
                    path: string
                    line: number
                    raw?: string
                }
                await holdNote(cfg.vault, path, async () => {
                    const content = await readTaskNote(req, path, line, raw)
                    let result
                    try {
                        result = removeTaskItem(content, line)
                    } catch {
                        throw new AppError('EINVAL', 'line out of range', 400)
                    }
                    await writeNote(cfg.vault, path, result.content)
                })
                return ok()
            },
            b => b.path,
        ),

        // Move a task LINE's whole block to another note, resolving `to` exactly like
        // POST /tasks/create's `file` (a taskFile ref: wikilink, bare name, or path).
        // Moving onto the note it's already in is a no-op that still reports success.
        'POST /tasks/move': mutatingHandler(async req => {
            const { path, line, to, raw } = (await req.json()) as {
                path: string
                line: number
                to: string
                raw?: string
            }
            const noteIds = (await listMarkdown(cfg.vault)).map(rel =>
                rel.endsWith('.md') ? rel.slice(0, -3) : rel,
            )
            const destPath = resolveTaskFilePath(to, noteIds)
            const refused = refusedNow(req)
            if ((await refused(path)) || (await refused(destPath))) throw new AppError('EINVAL', 'forbidden', 403)
            if (destPath === path) return ok({ path })

            const files = await getFileAccess()
            const move = async () => {
                const [source, destText] = await readSettled(
                    async () => [await files.readNote(cfg.vault, path), (await readIfThere(cfg.vault, destPath)) ?? ''],
                    async ([source, dest]) => {
                        // either note may have been hidden from an agent while the move waited for them
                        if ((await ctx.hiddenNow(req, path, source)) || (await refused(destPath, dest)))
                            throw new AppError('EINVAL', 'forbidden', 403)
                    },
                )
                checkTaskLine(source, line, raw)
                const { removed } = removeTaskItem(source, line)
                // before the destination is written: a source that cannot be written then would leave the task in both
                checkHoldKept(cfg.vault, path)
                const sep =
                    destText.length === 0 || destText.endsWith('\n') ? '' : '\n'
                // The destination is written first, so a failure leaves the task in the source.
                await writeNote(
                    cfg.vault,
                    destPath,
                    `${destText}${sep}${removed.join('\n')}\n`,
                )
                // Read again: two spellings of one file must not drop the appended block.
                try {
                    const now = checkTaskLine(await files.readNote(cfg.vault, path), line, source.split(/\r?\n/)[line])
                    await writeNote(cfg.vault, path, removeTaskItem(now, line).content)
                } catch (e) {
                    if (!['ECONFLICT', HOLD_LOST].includes(String((e as { code?: unknown }).code))) throw e
                    throw new AppError('ECONFLICT', `the task is in ${destPath}, and still in ${path}, which was changed meanwhile: remove it there`, 409)
                }
            }
            // Both notes are held for the whole move, in lock-name order (as holdEntry does), so
            // two moves running opposite ways never wait on each other.
            const name = (rel: string) => noteLockName(vaultRelative(cfg.vault, rel))
            const [first, second] = [path, destPath].sort((x, y) =>
                name(x) < name(y) ? -1 : 1,
            )
            await holdNote(cfg.vault, first, () =>
                name(first) === name(second)
                    ? move()
                    : holdNote(cfg.vault, second, move),
            )
            return ok({ path: destPath })
        }),

        // Archive completed/cancelled tasks. With a `path`, only that note; otherwise the whole
        // vault. The vault is snapshotted first, and nothing is removed if that fails or does not
        // hold a note about to change. Returns the count removed.
        'POST /tasks/archive': mutatingHandler(
            async req => {
                const { path } = (await req.json().catch(() => ({}))) as {
                    path?: string
                }
                // One note's read and its write are one hold; the vault-wide pass takes them note by note.
                const archiveNote = (rel: string) =>
                    holdNote(cfg.vault, rel, async () => {
                        const res = archiveResolvedTasks(
                            await readNote(cfg.vault, rel),
                        )
                        if (res.removed > 0)
                            await writeNote(cfg.vault, rel, res.content)
                        return res.removed
                    })
                await snapshotBeforeArchive(cfg.vault)
                const due: string[] = []
                // The vault-wide pass leaves out the notes hidden from an agent.
                const refused = await writeRefusedFor(req, ctx.denyEntriesAfterRead)
                for (const rel of path ? [path] : await listMarkdown(cfg.vault)) {
                    if (refused(rel)) continue
                    if (archiveResolvedTasks(await readNote(cfg.vault, rel)).removed > 0)
                        due.push(rel)
                }
                await requireInSnapshot(cfg.vault, due)
                let removed = 0
                let files = 0
                for (const rel of due) {
                    const n = await archiveNote(rel)
                    if (n > 0) {
                        removed += n
                        files++
                    }
                }
                return ok({ removed, files })
            },
            b => (b as { path?: string }).path,
        ),

        // The write seam for the "+ task" action: `file` is a taskFile REF (a wikilink, same
        // shape as source.from/source.ref), never a literal path — resolveTaskFilePath is what
        // makes that safe (see taskCreate.ts's header for the defect this fixes). Mutating, not
        // read-table: PUT /file doesn't invalidate, which is the exact race taskScope.ts's
        // header describes (a refetch right after a create legitimately missing the new row).
        // No `pathOf`: the written path isn't known until resolveTaskFilePath runs against the
        // vault's live note list, which pathOf can't do (it only sees the raw request body,
        // synchronously, before `run` executes) — so this always falls back to full invalidation,
        // same as /daily-note and the legacy branch of /cards/review above.
        'POST /tasks/create': mutatingHandler(async req => {
            const { file, body } = (await req.json()) as {
                file: string
                body: string
            }
            const path = await appendTaskLine(cfg.vault, file, body, refusedNow(req))
            return ok({ path })
        }),
    }
}
