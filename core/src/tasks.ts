// Parse Obsidian-style checkbox tasks out of markdown. One Task per checkbox list item,
// tracking the source file and 0-indexed line so the line can be toggled back in place.
//
// Fields are read in the BRACKET spelling only — `[due 2026-09-14]`, `[high]`, `[every week]`.
// The Obsidian-Tasks emoji signifiers are no longer a read path: they live in
// `core/src/taskLegacy.ts`, which exists so migration can convert a vault written in the old
// spelling exactly once. To this module an un-migrated line is a task whose description
// happens to contain an emoji, and nothing more.

import { getFileAccess } from './fileAccess'
import {
    reorderTaskBlocks,
    isResolvedStatus,
    collectBlock,
    endWithCode,
    statusFromChar,
    statusToChar,
} from './taskReorder'
import { readAllNotes } from './readAllNotes'
import { DATE_KEYS, advanceDateByRecurrence } from './taskFields'
import { TASK_LINE, parseTaskLine, extractTasks } from './taskParse'
import { readFences } from './codeFences'
import type { Task } from './taskParse'

export type TaskStatus = 'todo' | 'done' | 'in-progress' | 'cancelled' | 'other'
export type Priority = 'highest' | 'high' | 'medium' | 'low' | 'lowest' | 'none'

// The task line's grammar (TASK_LINE), its shape (Task) and its parser (parseTaskLine,
// extractTasks) now live in ./taskParse — split out so the frontend can value-import the
// parser without pulling this module's fileAccess -> files.ts (node:fs/node:path) deps along
// with it. `app/src/bases/taskScope.ts` imports parseTaskLine from ./taskParse directly for
// exactly that reason. Re-exported here so every existing `from "./tasks"` importer
// (server.ts, taskLegacy.ts, taskMigrate.ts, localBackend.ts, the test suites) keeps working
// unchanged, and so `TaskStatus`/`Priority` stay defined beside the Task shape that uses them.
export { TASK_LINE, parseTaskLine, extractTasks }
export type { Task }

export { DATE_KEYS as DATE_FIELD_NAMES }
// The pure write-backs live in ./taskStatus, split out for the same reason as ./taskParse.
export {
    toggleTaskLine,
    setTaskLineStatus,
    setTaskLineDate,
    applyTaskToggle,
} from './taskStatus'
export type { DateField } from './taskStatus'

// The pure block-reorder + status-char primitives live in ./taskReorder, and the pure
// recurrence arithmetic in ./taskFields (both imported above), so the frontend can import
// them without pulling this module's fileAccess → files.ts (node) deps. Re-exported so
// existing `from "./tasks"` importers (server.ts, taskLegacy.ts) keep working, and so
// statusFromChar/statusToChar are reachable as one pair from one place.
export {
    reorderTaskBlocks,
    isResolvedStatus,
    statusFromChar,
    statusToChar,
    advanceDateByRecurrence,
}

/**
 * Permanently remove every resolved (done/cancelled) task item — head line plus its
 * indented children and its code — from the content. Returns the rewritten content and the number of
 * task items removed; a checkbox inside a fenced code block is left alone. Pure; git keeps the history. Backs the "Archive tasks" commands.
 */
export function archiveResolvedTasks(content: string): {
    content: string
    removed: number
} {
    const eol = content.includes('\r\n') ? '\r\n' : '\n'
    const lines = content.split(/\r?\n/)
    const fences = readFences(lines)
    const out: string[] = []
    let removed = 0
    let i = 0
    while (i < lines.length) {
        if (fences.code[i] || !parseTaskLine(lines[i], '', i)) {
            out.push(lines[i])
            i++
            continue
        }
        const { items, end } = collectBlock(lines, i, fences)
        for (const it of items) {
            if (isResolvedStatus(it.status)) removed++
            else out.push(...it.lines)
        }
        // The code an archived task holds under a blank line goes with it.
        const last = items[items.length - 1]
        i = isResolvedStatus(last.status) ? endWithCode(lines, end - last.lines.length, end, fences) : end
    }
    return { content: out.join(eol), removed }
}

/** Read every markdown file in the vault and return all checkbox tasks across them. */
export async function collectVaultTasks(root: string): Promise<Task[]> {
    const { listMarkdown } = await getFileAccess()
    const rels = await listMarkdown(root)
    const contents = await readAllNotes(root, rels)
    const out: Task[] = []
    for (const { rel, content } of contents) {
        out.push(...extractTasks(content, rel))
    }
    return out
}

/**
 * Like collectVaultTasks, but restricted to an explicit set of vault-relative note
 * paths — the basis for scoped tasks (`source: tasks from [[Base]]`). Unreadable
 * paths are skipped. Reuses the pure per-file extractTasks so task fields, file path,
 * and line numbers stay identical (write-back relies on path+line).
 */
export async function collectTasksFromPaths(
    root: string,
    paths: string[],
): Promise<Task[]> {
    const contents = await readAllNotes(root, paths)
    return contents.flatMap(({ rel, content }) => extractTasks(content, rel))
}
