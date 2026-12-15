// app/src/daemon/runChangesText.ts
// Pure words and decisions behind a daemon log row's changes block (RunChanges.tsx): the closed
// row's `4 files` cell, the block's lines, the toast texts, whether a row draws the block at all
// and whether its run is still going. No framework imports, see runChangesText.test.ts.
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import type {
    LeftReason,
    RunFileView,
    RunView,
    UndoResult,
} from '../../../core/src/daemonRuns/types'

/** Where the log reads runs from. Task 8 backs it with the real api; stories back it with live
 *  fixture state. `undefined` = not loaded yet, `null` = the run has no record. */
export type RunSource = {
    view: (id: string) => RunView | null | undefined
    left: (id: string) => UndoResult['left']
    load: (id: string) => void
    busy: (id: string) => boolean
    putBack: (id: string) => void
    redo: (id: string) => void
}

export const NO_FILES = 'no files changed'
export const NOT_RECORDED =
    'changes were not recorded // turn on backups in settings'
export const NOT_RECORDED_FAILED = 'the changes of this run could not be recorded'
export const SOME_NOT_RECORDED = 'some changes could not be recorded'
export const PUT_BACK_DONE = 'changes put back'
export const DIFF_TRUNCATED = 'the rest is not shown // open the file'
export const DIFF_BINARY = 'not text // no preview'
export const OTHERS_HEADING = 'also changed while it ran // not put back'

/** `1 file` | `4 files`. */
export function filesLabel(n: number): string {
    return `${n} ${n === 1 ? 'file' : 'files'}`
}

/** The closed row's cell: set only on a finished run that changed files. */
export function closedFiles(e: ActivityEvent): string | null {
    if (e.event !== 'finished' || !e.run || !e.files || e.files < 1) return null
    return filesLabel(e.files)
}

/** `4 files changed`, or `no files changed` for none. */
export function changedHeadline(n: number): string {
    return n > 0 ? `${filesLabel(n)} changed` : NO_FILES
}

/** The word after a path: `new` or `deleted`; an edit says nothing. */
export function changeWord(change: RunFileView['change']): string | null {
    if (change === 'added') return 'new'
    if (change === 'deleted') return 'deleted'
    return null
}

/** A path split at its last `/`: `dir` keeps the slash, `name` is the file name. */
export function splitPath(path: string): { dir: string; name: string } {
    const i = path.lastIndexOf('/')
    return i < 0
        ? { dir: '', name: path }
        : { dir: path.slice(0, i + 1), name: path.slice(i + 1) }
}

const LEFT_WHY: Record<LeftReason, string> = {
    conflict: 'you edited the same lines since',
    edited: 'you edited it since',
    moved: 'you moved or deleted it since',
    exists: 'there is a file there now',
    unreadable: 'it could not be read',
}

/** The line under a left file's row: `left as it is // you edited the same lines since`. */
export function leftLine(l: UndoResult['left'][number]): string {
    return `left as it is // ${LEFT_WHY[l.reason] ?? LEFT_WHY.unreadable}`
}

/** The put back toast: `put back 4 files`, or `put back 3 of 4 files` when some were left. */
export function putBackMessage(total: number, left: number): string {
    return left > 0
        ? `put back ${total - left} of ${filesLabel(total)}`
        : `put back ${filesLabel(total)}`
}

/** The redo toast: `brought back 4 files`, `brought back 3 of 4 files` when some were left. */
export function redoMessage(total: number, left: number): string {
    return left > 0
        ? `brought back ${total - left} of ${filesLabel(total)}`
        : `brought back ${filesLabel(total)}`
}

/** A run still going: its `started` row has no later event of the same job, and the daemon has not
 *  restarted since (a restart kills a run in flight, leaving a record with no end). */
export function runIsLive(events: ActivityEvent[], e: ActivityEvent): boolean {
    if (e.event !== 'started') return false
    const at = Date.parse(e.ts)
    return !events.some(o => {
        if (o === e || Date.parse(o.ts) <= at) return false
        if (o.kind === 'daemon') return o.event === 'brain-started'
        return o.kind === e.kind && o.name === e.name
    })
}

export type RunBlock = 'none' | 'loading' | 'block'

/** Whether an event's open row draws the block. No `run`, or a run with no record: no block. A
 *  `started` row draws it only while its run has no end (the `finished` row carries it after). */
export function runBlock(
    e: ActivityEvent,
    view: RunView | null | undefined,
): RunBlock {
    if (!e.run || view === null) return 'none'
    if (e.event === 'started') {
        return view && !view.endedAt ? 'block' : 'none'
    }
    return view ? 'block' : 'loading'
}

/** The one line that stands in for the whole block, or null when the block is drawn: backups off,
 *  or a run whose recording failed before it kept any file. */
export function notRecordedLine(view: RunView): string | null {
    if (view.unrecorded === 'no-repo') return NOT_RECORDED
    if (view.unrecorded === 'failed' && view.files.length === 0 && view.others.length === 0)
        return NOT_RECORDED_FAILED
    return null
}

/** The muted line after a drawn block when part of the run could not be recorded. */
export function partlyRecordedLine(view: RunView): string | null {
    return view.unrecorded === 'failed' && notRecordedLine(view) === null
        ? SOME_NOT_RECORDED
        : null
}
