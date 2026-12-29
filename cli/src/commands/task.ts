// Task command group for the `bismuth` CLI.
// Wraps core's task extraction (collectVaultTasks), the Bases filter language (`--query`
// accepts either a bases expression or legacy Tasks-DSL text, translated on the way in —
// see taskDsl.ts), and the toggle edit (applyTaskToggle). The toggle command
// mutates a vault file directly — the app's file watcher picks up the write live —
// mirroring server.ts's POST /tasks/toggle handler.
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { noteOwnEdit } from '../noteOwn'
import type { CommandMap } from '../types'
import { bool, fail, flag, out, positionals, requireVault } from '../args'
import { todayISO } from '../../../core/src/dates'
import {
    collectVaultTasks,
    applyTaskToggle,
    archiveResolvedTasks,
} from '../../../core/src/tasks'
import { requireInSnapshot, snapshotBeforeArchive } from '../../../core/src/snapshotGuard'
import {
    translateTaskDsl,
    looksLikeTaskDsl,
    applyTaskSort,
} from '../../../core/src/bases/taskDsl'
import { exprProblem } from '../../../core/src/bases/queryProblems'
import { passesFilter } from '../../../core/src/bases/filters'
import { toContext } from '../../../core/src/bases/query'
import { taskToRow } from '../../../core/src/bases/taskRow'
import type { Task } from '../../../core/src/tasks'
import { migrateContent } from '../../../core/src/taskMigrate'
import { readNote, writeNote, listMarkdown } from '../../../core/src/files'
import { holdNote } from '../../../core/src/noteWriteLock'
import {
    agentDenyEntries,
    filterByPath,
    isDeniedPath,
} from '../../../core/src/visibilityFilter'

// Sorting shares taskDsl.ts's applyTaskSort with source.ts — see its own doc comment
// for why that matters (priority ranks by urgency, not alphabetically; an undated task
// sorts last). Reads the property straight off the Task: every SortSpec translateTaskDsl
// produces names a field Task already carries under the same key (`note.due` -> `due`),
// so there is no need to round-trip through taskToRow/rowToTask — which would silently
// drop `indent`, a field the row shape doesn't carry.
const taskProperty = (t: Task, property: string): unknown =>
    (t as unknown as Record<string, unknown>)[
        property.startsWith('note.') ? property.slice(5) : property
    ]

export const commands: CommandMap = {
    'task list': {
        summary:
            'List all checkbox tasks in the vault (optionally filtered by a Bases filter expression, or legacy Tasks-query DSL text)',
        usage: '[--query <expr>]',
        run: async args => {
            const vault = requireVault(args)
            // Filter by note path BEFORE the query, sort and errors list, so a hidden note's
            // tasks cannot reach any of them. agentDenyEntries throws when visibility cannot
            // be determined: let it propagate (fail closed).
            const deny = await agentDenyEntries(vault)
            const tasks = filterByPath(
                await collectVaultTasks(vault),
                deny,
                t => t.path,
            )
            const query = flag(args, 'query')
            if (query === undefined) {
                out(tasks, args)
                return
            }
            const isDsl = looksLikeTaskDsl(query)
            const translation = isDsl ? translateTaskDsl(query, todayISO()) : undefined
            const expr = isDsl ? translation!.where : query
            const filtered = expr
                ? tasks.filter(t => passesFilter(expr, toContext(taskToRow(t))))
                : tasks
            // `sort by …` used to run in the same pass as the filter (the old
            // evaluator's runTaskQuery); dropping it here would silently make the CLI's
            // own sort a no-op, exactly like the resolveSource bug this mirrors.
            const sorted = isDsl
                ? applyTaskSort(filtered, translation!.sort, taskProperty)
                : filtered
            // Diagnostics for a typo'd filter: with degrade-to-true the FILTERING is
            // correct even for an unrecognized leaf, but a user gets no signal at all
            // that part of their query was ignored unless this is surfaced, matching
            // the old evaluator's errors[]. An expression whose end is not read, or that does
            // not parse at all, is named here too.
            const problem = isDsl ? undefined : exprProblem(query)
            const errors = problem
                ? [problem]
                : (translation?.unrecognized ?? []).map(leaf => `unrecognized filter: ${leaf}`)
            out({ tasks: sorted, errors }, args)
        },
    },
    'task toggle': {
        summary:
            "Toggle a task's done state at <file>:<line> (1-based line number), or set an explicit status char with --status",
        usage: '<file> <line> [--status <char>]',
        run: async args => {
            const vault = requireVault(args)
            const [file, lineStr] = positionals(args)
            if (!file || lineStr === undefined)
                fail('usage: task toggle <file> <line>')
            const line = Number(lineStr)
            if (!Number.isInteger(line) || line < 1)
                fail(`invalid line number: ${lineStr}`)
            const status = flag(args, 'status')
            if (status !== undefined) {
                if (status.length !== 1)
                    fail(`--status must be a single character: ${status}`)
                const code = status.charCodeAt(0)
                // Reject C0 controls + DEL (they either desync TASK_LINE's parse or, for \n/\r, physically
                // split the file) — except tab, which TASK_LINE's `.` happily matches and round-trips fine.
                if ((code < 0x20 && code !== 0x09) || code === 0x7f) {
                    fail(
                        `--status must be a printable character (letters, digits, space, tab, punctuation) — got a control character (code ${code})`,
                    )
                }
            }
            // Read and write under one hold so an app save to this note between them is not lost.
            await holdNote(vault, file, async () => {
                const content = await readNote(vault, file)
                const next = applyTaskToggle(content, line - 1, status, todayISO())
                await writeNote(vault, file, next)
                noteOwnEdit(vault, file, content, next)
            })
            out('ok', args)
        },
    },
    'task archive': {
        summary:
            'Permanently remove completed/cancelled tasks — mirrors POST /tasks/archive. With <file>, only that note; omitted, the whole vault. Removal is permanent; a git snapshot is taken first',
        usage: '[<file>]',
        run: async args => {
            const vault = requireVault(args)
            const [named] = positionals(args)
            const file = named && isAbsolute(named) ? relative(resolve(vault), named).split(sep).join('/') : named
            if (file === '') fail(`not a note: ${named}`) // the vault itself, which must not read as no file
            const deny = await agentDenyEntries(vault)
            if (file && isDeniedPath(deny, file)) fail(`not available: ${file}`)
            const rels = file ? [file] : filterByPath(await listMarkdown(vault), deny, r => r)
            try {
                await snapshotBeforeArchive(vault)
            } catch (e) {
                fail((e as Error).message)
            }
            let removed = 0
            let files = 0
            const skipped: Array<{ file: string; error: string }> = []
            const skip = (rel: string, err: unknown) => {
                if (file) throw err // the one note asked for: nothing else to go on with
                skipped.push({ file: rel, error: err instanceof Error ? err.message : String(err) })
            }
            const due: string[] = []
            for (const rel of rels) {
                try {
                    if (archiveResolvedTasks(await readNote(vault, rel)).removed > 0) due.push(rel)
                } catch (err) {
                    skip(rel, err)
                }
            }
            try {
                await requireInSnapshot(vault, due)
            } catch (e) {
                fail((e as Error).message)
            }
            for (const rel of due) {
                try {
                    const n = await holdNote(vault, rel, async () => {
                        const before = await readNote(vault, rel)
                        const res = archiveResolvedTasks(before)
                        if (res.removed > 0) {
                            await writeNote(vault, rel, res.content)
                            noteOwnEdit(vault, rel, before, res.content)
                        }
                        return res.removed
                    })
                    if (n > 0) {
                        removed += n
                        files++
                    }
                } catch (err) {
                    skip(rel, err)
                }
            }
            out({ removed, files, ...(skipped.length > 0 && { skipped }) }, args)
        },
    },
    'task migrate': {
        summary:
            'Rewrite emoji task signifiers to bracket fields across the vault. Run by hand; the app also runs this automatically the first time it opens a vault. --dry-run reports per-file counts and writes nothing',
        usage: '[--dry-run]',
        run: async args => {
            const vault = requireVault(args)
            const dryRun = bool(args, 'dry-run')
            // An agent skips restricted notes entirely, so the report never names one.
            const rels = filterByPath(
                await listMarkdown(vault),
                await agentDenyEntries(vault),
                r => r,
            )
            const files: Array<{ file: string; changed: number }> = []
            const skipped: Array<{ file: string; error: string }> = []
            // Lines the rewrite could not round-trip — in practice a calendar-impossible
            // date, which the emoji path accepted by shape alone and the bracket grammar
            // rejects, so it lands as literal description text. Named here (with the
            // rewritten text) because that is the only way a user finds them.
            const flagged: Array<{ file: string; line: number; text: string }> =
                []
            let changed = 0
            // Each file's read/migrate/write is its own try/catch so one unreadable
            // file (permissions, a broken symlink, …) cannot abort the run and leave
            // the vault half migrated — it is skipped and reported, the rest proceed.
            for (const rel of rels) {
                try {
                    const res = await holdNote(vault, rel, async () => {
                        const before = await readNote(vault, rel)
                        const r = migrateContent(before)
                        if (r.changed > 0 && !dryRun) {
                            await writeNote(vault, rel, r.content)
                            noteOwnEdit(vault, rel, before, r.content)
                        }
                        return r
                    })
                    if (res.changed > 0) {
                        files.push({ file: rel, changed: res.changed })
                        changed += res.changed
                        const lines = res.content.split(/\r\n|\r|\n/)
                        for (const line of res.flagged)
                            flagged.push({
                                file: rel,
                                line,
                                text: lines[line] ?? '',
                            })
                    }
                } catch (err) {
                    skipped.push({
                        file: rel,
                        error: err instanceof Error ? err.message : String(err),
                    })
                }
            }
            out({ changed, files, flagged, skipped }, args)
        },
    },
}
