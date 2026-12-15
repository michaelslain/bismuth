// core/src/daemonRuns/view.ts
// A run's record as the log shows it: per file the change, the counts and the diff hunks. The diff
// is git's own, run between the two blobs in the area's repo.

import { cpus } from 'node:os'
import { join } from 'node:path'
import { areaRoot, gitRaw, readRun, writeBlob } from './store'
import { recordingActive } from './userWrites'
import type { DiffHunk, DiffLine, RunFile, RunFileView, RunRecord, RunView } from './types'

/** Diff lines kept per file; counts stay whole past it. */
export const DIFF_LINE_CAP = 400

const dec = new TextDecoder()

function viewPath(f: RunFile): string {
    return f.area === 'memory' ? `.daemon/memory/${f.path}` : f.path
}

function changeOf(f: RunFile): RunFileView['change'] {
    const first = f.edits[0]
    const last = f.edits[f.edits.length - 1]
    if (!first || !last) return 'edited'
    if (first.before === null && last.after !== null) return 'added'
    if (last.after === null && first.before !== null) return 'deleted'
    return 'edited'
}

type Diff = { hunks: DiffHunk[]; added: number; removed: number; binary: boolean }

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** Parse the hunks out of `git diff -U3` output; counts every added and removed line. */
function parseDiff(out: string): Diff {
    const d: Diff = { hunks: [], added: 0, removed: 0, binary: false }
    let cur: DiffHunk | null = null
    for (const line of out.split('\n')) {
        const h = HUNK_RE.exec(line)
        if (h) {
            cur = { oldStart: Number(h[1]), newStart: Number(h[2]), lines: [] }
            d.hunks.push(cur)
            continue
        }
        if (!cur) {
            if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) d.binary = true
            continue
        }
        const c = line[0]
        if (c === '+') {
            d.added++
            cur.lines.push({ kind: 'add', text: line.slice(1) })
        } else if (c === '-') {
            d.removed++
            cur.lines.push({ kind: 'del', text: line.slice(1) })
        } else if (c === ' ') cur.lines.push({ kind: 'same', text: line.slice(1) })
        // `\ No newline at end of file` and the empty tail carry no line of their own
    }
    return d
}

async function diffBlobs(
    vault: string,
    f: RunFile,
    before: string | null,
    after: string | null,
): Promise<Diff> {
    const root = areaRoot(vault, f.area)
    try {
        const empty = before === null || after === null ? await writeBlob(vault, f.area, new Uint8Array()) : ''
        const r = await gitRaw(root, [
            '-c',
            'core.quotepath=false',
            'diff',
            '--no-color',
            '--no-ext-diff',
            '--no-textconv',
            '-U3',
            before ?? empty,
            after ?? empty,
        ])
        // `git diff` between two blobs exits 0 whether or not they differ
        if (r.code !== 0) return { hunks: [], added: 0, removed: 0, binary: true }
        return parseDiff(dec.decode(r.out))
    } catch {
        return { hunks: [], added: 0, removed: 0, binary: true }
    }
}

/** Cut hunks to `cap` lines in all; the last kept hunk may be cut short. */
function capHunks(hunks: DiffHunk[], cap: number): { hunks: DiffHunk[]; truncated: boolean } {
    const out: DiffHunk[] = []
    let left = cap
    for (const h of hunks) {
        if (left <= 0) return { hunks: out, truncated: true }
        if (h.lines.length <= left) {
            out.push(h)
            left -= h.lines.length
        } else {
            const lines: DiffLine[] = h.lines.slice(0, left)
            out.push({ ...h, lines })
            return { hunks: out, truncated: true }
        }
    }
    return { hunks: out, truncated: false }
}

async function fileView(vault: string, f: RunFile): Promise<RunFileView> {
    const v: RunFileView = {
        area: f.area,
        path: viewPath(f),
        change: changeOf(f),
        added: 0,
        removed: 0,
        hunks: [],
    }
    // One edit is one diff, before to after. A file someone else changed between two of the daemon's
    // edits shows each edit's own diff in turn, so the person's change is never drawn as the run's.
    const pairs = f.edits.map(e => ({ before: e.before, after: e.after }))
    const hunks: DiffHunk[] = []
    for (const p of pairs) {
        const d = await diffBlobs(vault, f, p.before, p.after)
        if (d.binary) {
            v.binary = true
            v.added = 0
            v.removed = 0
            v.hunks = []
            return v
        }
        v.added += d.added
        v.removed += d.removed
        hunks.push(...d.hunks)
    }
    const capped = capHunks(hunks, DIFF_LINE_CAP)
    v.hunks = capped.hunks
    if (capped.truncated) v.truncated = true
    return v
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
    const out = new Array<R>(items.length)
    let next = 0
    const worker = async () => {
        for (;;) {
            const i = next++
            if (i >= items.length) return
            out[i] = await fn(items[i]!)
        }
    }
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
    return out
}

/** The run's changes for the log, or null for an unknown run. */
export async function viewRun(vault: string, id: string): Promise<RunView | null> {
    const r = await readRun(join(vault, '.daemon'), id)
    return r && viewRecord(vault, r)
}

/** The changes of a record already read: a caller that filters by the record filters this same one. */
export async function viewRecord(vault: string, r: RunRecord): Promise<RunView> {
    const n = Math.max(2, Math.min(6, cpus().length - 1))
    const [files, others] = await Promise.all([
        pool(r.files, n, f => fileView(vault, f)),
        pool(r.others, n, f => fileView(vault, f)),
    ])
    const v: RunView = { id: r.id, kind: r.kind, name: r.name, startedAt: r.startedAt, files, others }
    if (r.endedAt !== undefined) v.endedAt = r.endedAt
    if (r.unrecorded !== undefined) v.unrecorded = r.unrecorded
    // The daemon died in the middle of it: what its last tool call wrote was never looked at.
    else if (r.endedAt === undefined && !recordingActive(vault, r.id)) v.unrecorded = 'failed'
    // A put back cut short is not put back: the log offers it again, which finishes it.
    if (r.undone && !r.undone.applying) {
        v.undoneAt = r.undone.at
        if (r.undone.left?.length) v.left = r.undone.left
        if (r.undone.partial) v.partial = true
    }
    return v
}
