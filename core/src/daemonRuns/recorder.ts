// core/src/daemonRuns/recorder.ts
// Records what one daemon run changed. A run is a timeline of tree snapshots of the vault repo and
// the memory repo, taken at run start, before and after every tool call, and at run end. Each
// interval between neighbouring snapshots is the daemon's only where a tool call was open, could
// touch that path, and the app did not itself save that path in the interval (userWrites).
// Everything else that changed is `others`, and so is a symlink: git keeps where it points, not a
// file's contents. Runs can overlap: a file tool notes the files it has open, so another run's shell
// call does not claim them, while two shell calls open at once in two runs both claim a change. The
// record is rewritten, with its blobs pinned, after every interval that changed something, so a
// daemon that dies mid-run leaves a usable record.
//
// Recording never breaks a run: every failure is caught and logged, and the run goes on. The only
// delay it adds is the snapshots themselves, which are serialized; `toolStarted` resolves once its
// before-snapshot is done, so a tool never writes ahead of it. No git call in a snapshot lasts past
// `GIT_LIMIT_MS`, and after two failed snapshots in a row an area is no longer recorded for that run.
// What could not be recorded is said on the record (`unrecorded: 'failed'`), beside what was.

import { isAbsolute, join, relative, sep } from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { markRunChanges, type RunChange } from '../aiLines/runLines'
import { marksPlace, markingAt, type MarksPlace } from '../aiLines/store'
import { openTreeSnapshots, snapshotsLeaveFolder, type TreeSnapshots } from '../backup'
import { isProbe } from '../liveWatch'
import { PLAN_STATE_FILE } from '../planStateFile'
import { leadsTo } from '../visibility'
import { areaRoot, gitRaw, newRunId, pinRun, writeRun } from './store'
import {
    foldPath,
    noteToolWindow,
    normalizeWritePath,
    otherWritesBetween,
    recordingEnded,
    recordingStarted,
    vaultSpellings,
    type IsOfSession,
} from './userWrites'
import type { FileEdit, RunArea, RunFile, RunKind, RunRecord } from './types'

/** The only files a tool call can touch (absolute or vault-relative; a folder covers what is under
 *  it). Absent: anything. */
export type ToolTouch = {
    paths?: string[]
    /** Its shell command brings in text that others wrote (aiLines/othersText.ts), so what changes is not marked as ai's. */
    isOthersText?: boolean
    /** The call is the guard's, which puts back what the run changed. */
    putsBack?: boolean
}

export type RunRecorder = {
    id: string
    /** Resolves once the snapshot before the call is done. */
    toolStarted(key: string, t: ToolTouch): Promise<void>
    /** `t` stands in for the start when no start was seen for `key`. */
    toolFinished(key: string, t?: ToolTouch): Promise<void>
    /** Writes the final record. Undefined when it could not be written. */
    finish(): Promise<{ run: string; files: number } | undefined>
    /** Resolves once what the run wrote so far is marked as the AI's; never rejects. */
    marked?(): Promise<void>
}

const AREAS: RunArea[] = ['vault', 'memory']
const NUL = /^0+$/
const LINK = '120000'
const GITLINK = '160000'
/** The most one git call of a snapshot may hold up a tool call. */
const GIT_LIMIT_MS = 10_000
/** Failed snapshots in a row after which an area is given up for the run. */
const MAX_FAILS = 2

const log = (what: string, e: unknown) =>
    console.error(`[daemon-runs] ${what}: ${e instanceof Error ? e.message : String(e)}`)

/** The files the daemon keeps for itself, by their names in `.daemon` (docs/daemon/storage.md). In a `.daemon` that is a
 *  link to a folder of the vault git leaves none of them out, and a note of the person's may be in a folder of the same
 *  name, so each is told by its whole name. */
const KEPT_BY_DAEMON = new RegExp(
    `^\\.daemon/(${[
        String.raw`(crons|processes|pages|buttons)/\..*`,
        String.raw`logs/(activity-[\d-]+\.jsonl|\.errored-chats\.jsonl|[^/]+\.(stdout|stderr)\.log|runs/([^/]+\.json|[^/]+\.(lock|done)|\.[^/]+\.tmp)|sessions/.+\.jsonl?)`,
        String.raw`state/(cron-seen\.json|user-writes[^/]*\.jsonl|recording/[0-9a-z]{9}-[0-9a-z]{10}|moves-owed/[^/]+\.json|ai-lines/[0-9a-f]{32}\.json)`,
        String.raw`(logs|state)/(.*/)?\.[0-9a-f]{16}\.\d+\.\d+\.tmp`,
        String.raw`locks/(\.[0-9a-f]{16}|\.?large-move)\.lock(\.[^/]+)?`,
        String.raw`tmp/sandbox/[^/]+\.sb`,
        String.raw`calendar-plan\.json|commented-lines|session-ids?(-legacy)?|codex-session-id`,
    ].join('|')})$`,
)

/** Paths that are the daemon's own machinery, never a change worth listing. */
function isMachinery(vaultRel: string): boolean {
    if (vaultRel === '.daemon/logs' || vaultRel.startsWith('.daemon/logs/')) return true
    if (vaultRel === '.daemon/state' || vaultRel.startsWith('.daemon/state/')) return true
    if (vaultRel === PLAN_STATE_FILE) return true
    if (vaultRel === '.git' || vaultRel.startsWith('.git/')) return true
    // the app's file watcher drops a probe file in the vault while it starts, even mid-run
    if (isProbe(vaultRel)) return true
    return vaultRel.split('/').some(s => s === '.triggers' || s === '.state')
}

/** The folder of the vault, not the vault itself, that a link in place of its whole `.daemon` leads to, vault-relative.
 *  Null for a `.daemon` that is a folder, or that is kept outside. */
function linkedDaemon(vault: string): string | null {
    const rel = relative(leadsTo(vault), leadsTo(join(vault, '.daemon')))
    if (rel === '' || rel === '.daemon' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
    return normalizeWritePath(rel)
}

/** `link`: a symlink before or after, so its blobs are not a file's contents. */
type Change = { path: string; before: string | null; after: string | null; link: boolean }

/** What differs between two trees of one repo; a rename is a delete plus an add. */
async function diffTrees(
    root: string,
    a: string,
    b: string,
    timeoutMs: number,
): Promise<Change[]> {
    const r = await gitRaw(root, ['diff-tree', '-r', '-z', '--no-renames', '--raw', a, b], {
        timeoutMs,
    })
    if (r.code !== 0) throw new Error('git diff-tree failed')
    const tokens = new TextDecoder().decode(r.out).split('\0')
    const out: Change[] = []
    for (let i = 0; i + 1 < tokens.length; i += 2) {
        const meta = tokens[i]!.split(' ')
        // :<old mode> <new mode> <old sha> <new sha> <status>
        if (meta.length < 5 || !meta[0]!.startsWith(':')) continue
        const [oldMode, newMode, oldSha, newSha] = [meta[0]!.slice(1), meta[1]!, meta[2]!, meta[3]!]
        if (oldMode === GITLINK || newMode === GITLINK) continue // a nested repo, not a file
        const before = NUL.test(oldSha) ? null : oldSha
        const after = NUL.test(newSha) ? null : newSha
        if (before === after) continue // a mode change: nothing to put back
        const link = oldMode === LINK || newMode === LINK
        out.push({ path: tokens[i + 1]!, before, after, link })
    }
    return out
}

/** Add one interval's change of a file to a list, joining it to the file's last edit when the blob
 *  chain is unbroken (nobody else changed it in between). A file back at its start is dropped. */
function addEdit(list: RunFile[], area: RunArea, path: string, e: FileEdit): void {
    let f = list.find(x => x.area === area && x.path === path)
    if (!f) {
        f = { area, path, edits: [] }
        list.push(f)
    }
    const last = f.edits[f.edits.length - 1]
    if (last && last.after === e.before) {
        if (last.before === e.after) f.edits.pop()
        else f.edits[f.edits.length - 1] = { before: last.before, after: e.after }
    } else f.edits.push({ before: e.before, after: e.after })
    if (f.edits.length === 0) list.splice(list.indexOf(f), 1)
}

/** Takes the edits of a file off `lists` that `c` leads back over, the last first, whichever list each is on. False, with
 *  nothing done, when `c` does not end where one of them began. */
function dropEdits(lists: RunFile[][], area: RunArea, c: Omit<Change, 'link'>): boolean {
    const files = lists.flatMap(list => list.filter(f => f.area === area && f.path === c.path).map(f => ({ list, f, left: f.edits.length })))
    let at = c.before
    do {
        const on = files.find(({ f, left }) => left > 0 && f.edits[left - 1]!.after === at)
        if (!on) return false
        at = on.f.edits[(on.left -= 1)]!.before
    } while (at !== c.after)
    for (const { list, f, left } of files) {
        f.edits.length = left
        if (left === 0) list.splice(list.indexOf(f), 1)
    }
    return true
}

/** Whether the area has a repo to snapshot: none (or none with a commit), one that works, or one
 *  git cannot read. One whose snapshots would leave the area is as good as one it cannot read. */
async function repoState(
    vault: string,
    area: RunArea,
    timeoutMs: number,
): Promise<'none' | 'ready' | 'broken'> {
    const root = areaRoot(vault, area)
    if ((await snapshotsLeaveFolder(root)) !== null) return 'broken'
    if (!existsSync(join(root, '.git'))) return 'none'
    try {
        const r = await gitRaw(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], {
            timeoutMs,
        })
        return r.code === 0 ? 'ready' : r.code === 1 ? 'none' : 'broken'
    } catch {
        return 'broken'
    }
}

/** Whether the vault's disk takes two spellings of a name in different case for one file. */
function foldsCase(vault: string): boolean {
    try {
        const [a, b] = ['.daemon', '.DAEMON'].map(d => statSync(join(vault, d)))
        return a!.ino === b!.ino && a!.dev === b!.dev
    } catch {
        return false
    }
}

/** An open tool call: the files it can touch in every spelling (null = anything), and what closes
 *  its note to other runs. */
type OpenTool = { paths: string[] | null; isOthersText?: boolean; putsBack?: boolean; close: () => void }

type AreaState = {
    area: RunArea
    root: string
    snaps: TreeSnapshots
    prev: { tree: string; at: number }
    /** The tree the run began at. */
    first: string
    /** Tool calls open at any point since `prev`. */
    tools: Set<OpenTool>
    /** What git could not take when the run started: not this run's doing. */
    skippedAtStart: Set<string>
    /** A path git could take at the start, or that was not there, is now left out. */
    missing: boolean
    /** Failed snapshots in a row. */
    fails: number
}

class Recording {
    readonly record: RunRecord
    private chain: Promise<unknown> = Promise.resolve()
    private saving: Promise<void> = Promise.resolve()
    private marking: Promise<void> = Promise.resolve()
    private readonly open = new Map<string, OpenTool>()
    private areas: AreaState[] = []
    private foldCase = false
    /** {@link linkedDaemon} as the run found it: a script of the run can lead the link elsewhere. */
    private linked: string | null = null
    /** Where the marks of ai's lines were as the run began, for the same reason. */
    private marksAt: MarksPlace | undefined
    private done: Promise<{ run: string; files: number } | undefined> | null = null
    private readonly dir: string

    constructor(
        private readonly vault: string,
        record: RunRecord,
        private readonly limitMs: number,
        private readonly isOfSession: IsOfSession | undefined,
    ) {
        this.record = record
        this.dir = join(vault, '.daemon')
    }

    /** First snapshots. Anything but 'ok' is why the vault repo cannot be recorded. */
    async begin(): Promise<'ok' | 'no-repo' | 'failed'> {
        this.foldCase = foldsCase(this.vault)
        this.linked = linkedDaemon(this.vault)
        this.marksAt = marksPlace(this.vault)
        for (const area of AREAS) {
            const state = await repoState(this.vault, area, this.limitMs)
            if (state === 'none') {
                if (area === 'vault') return 'no-repo'
                continue
            }
            const root = areaRoot(this.vault, area)
            const snaps = openTreeSnapshots(root, { timeoutMs: this.limitMs, verbatim: true })
            const at = Date.now()
            const first = state === 'ready' ? await snaps.take() : null
            if (!first) {
                await snaps.close()
                log(`${area} snapshot`, 'the first one failed')
                if (area === 'vault') return 'failed'
                this.record.unrecorded = 'failed'
                continue
            }
            this.areas.push({
                area,
                root,
                snaps,
                prev: { tree: first.tree, at },
                first: first.tree,
                tools: new Set(),
                skippedAtStart: new Set(first.skipped),
                missing: false,
                fails: 0,
            })
        }
        return 'ok'
    }

    private enqueue<T>(job: () => Promise<T>): Promise<T | undefined> {
        const next = this.chain.then(job, job).catch(e => {
            log('recording step failed', e)
            return undefined
        })
        this.chain = next
        return next
    }

    toolStarted(key: string, t: ToolTouch): Promise<void> {
        if (this.done) return Promise.resolve()
        return this.enqueue(async () => {
            await this.advance([])
            const had = this.open.get(key)
            const tool = this.openTool(t)
            // one key opened twice: the call may touch what either may
            this.open.set(key, had ? this.merge(had, tool) : tool)
        }).then(() => undefined)
    }

    toolFinished(key: string, t?: ToolTouch): Promise<void> {
        if (this.done) return Promise.resolve()
        // The call is over now, however long the snapshot waits its turn.
        this.open.get(key)?.close()
        // With no start seen, it may have written at any time since the last snapshot.
        const late = !this.open.has(key) && t ? this.openTool(t, this.areas[0]?.prev.at) : null
        late?.close()
        return this.enqueue(async () => {
            this.open.get(key)?.close()
            await this.advance(!this.open.has(key) && late ? [late] : [])
            this.open.delete(key)
        }).then(() => undefined)
    }

    marked(): Promise<void> {
        return this.marking
    }

    finish(): Promise<{ run: string; files: number } | undefined> {
        this.done ??= this.enqueue(async () => {
            await this.advance([], true)
            for (const tool of this.open.values()) tool.close()
            await Promise.all(this.areas.map(st => st.snaps.close()))
            this.record.endedAt = new Date().toISOString()
            let written = true
            try {
                await this.persist()
            } catch (e) {
                log('final record', e)
                written = false
            }
            try {
                recordingEnded(this.vault, this.record.id)
            } catch (e) {
                log('recording marker', e)
            }
            return written ? { run: this.record.id, files: this.record.files.length } : undefined
        })
        return this.done
    }

    private merge(a: OpenTool, b: OpenTool): OpenTool {
        return {
            paths: a.paths && b.paths ? [...a.paths, ...b.paths] : null,
            isOthersText: a.isOthersText || b.isOthersText,
            putsBack: a.putsBack && b.putsBack,
            close: () => {
                a.close()
                b.close()
            },
        }
    }

    /** Whether the vault-relative `path` is a file the daemon keeps for itself in {@link linked}. */
    private isKeptInLinked(path: string): boolean {
        const at = normalizeWritePath(path)
        return this.linked !== null && at.startsWith(`${this.linked}/`) && KEPT_BY_DAEMON.test(`.daemon${at.slice(this.linked.length)}`)
    }

    /** Resolve what a tool call can touch, before it runs, and tell the other runs about it. */
    private openTool(t: ToolTouch, fromMs?: number): OpenTool {
        if (!t.paths) return { paths: null, isOthersText: t.isOthersText, close: () => {} }
        const paths = t.paths.flatMap(p =>
            vaultSpellings(
                this.vault,
                p.startsWith('~/')
                    ? join(homedir(), p.slice(2))
                    : isAbsolute(p)
                      ? p
                      : join(this.vault, p),
            ),
        )
        const close =
            paths.length > 0 ? noteToolWindow(this.vault, this.record.id, paths, fromMs, t.putsBack) : () => {}
        return { paths, putsBack: t.putsBack, close }
    }

    /** Saves go one after another, each of the record as it stood when its turn came. */
    private persist(): Promise<void> {
        const save = async () => {
            const r = structuredClone(this.record)
            await pinRun(this.vault, r) // before the record names a blob, the blob is pinned
            await writeRun(this.dir, r)
        }
        const next = this.saving.then(save, save)
        this.saving = next.catch(() => {})
        return next
    }

    private couldTouch(t: OpenTool, path: string): boolean {
        if (!t.paths) return true
        const same = this.foldCase ? foldPath : normalizeWritePath
        const target = same(path)
        return t.paths.some(p => {
            const own = same(p)
            return own === '' || target === own || target.startsWith(`${own}/`)
        })
    }

    /** Snapshot one area and attribute what changed since its last snapshot. False when that could
     *  not be done; the next interval then covers this one too. */
    private async step(
        st: AreaState,
        extra: OpenTool[],
    ): Promise<{ ok: boolean; changed: boolean }> {
        for (const t of this.open.values()) st.tools.add(t)
        for (const t of extra) st.tools.add(t)
        const at = Date.now()
        try {
            // without a repo of its own git would answer for one around it
            const snap = existsSync(join(st.root, '.git')) ? await st.snaps.take() : null
            if (!snap) throw new Error('git could not take it')
            const changes =
                snap.tree === st.prev.tree
                    ? []
                    : await diffTrees(st.root, st.prev.tree, snap.tree, this.limitMs)
            let changed = false
            const ours: RunChange[] = []
            if (changes.length > 0) {
                const { id } = this.record
                const { isOthers, isPutBack } = otherWritesBetween(this.vault, id, st.prev.at, Date.now(), this.isOfSession)
                for (const { link, ...c } of changes) {
                    const rel = st.area === 'memory' ? `.daemon/memory/${c.path}` : c.path
                    if (isMachinery(rel) || this.isKeptInLinked(rel)) continue
                    const tools = [...st.tools].filter(t => this.couldTouch(t, rel))
                    changed = true
                    // Never the run's: putting that back would write what a script had put there
                    const isBack = rel.endsWith('.md') && (isPutBack(rel) || tools.some(t => t.putsBack))
                    if (isBack && dropEdits([this.record.files, this.record.others], st.area, c)) continue
                    const claimed = !link && !isBack && !isOthers(rel) && tools.some(t => !t.putsBack)
                    if (claimed && st.area === 'vault') ours.push(c)
                    addEdit(claimed ? this.record.files : this.record.others, st.area, c.path, c)
                }
            }
            if (ours.length > 0 && ![...st.tools].some(t => t.isOthersText)) this.mark(ours, [st.prev.tree, st.first])
            st.prev = { tree: snap.tree, at }
            st.missing = snap.skipped.some(l => !st.skippedAtStart.has(l))
            st.tools.clear()
            st.fails = 0
            return { ok: true, changed }
        } catch (e) {
            log(`${st.area} snapshot`, e)
            st.fails++
            return { ok: false, changed: false }
        }
    }

    /** Marks what the run wrote in notes as the AI's, after the marks before it. Neither a tool call nor the end of the
     *  run waits for it. */
    private mark(changes: RunChange[], trees: string[]): void {
        const { name } = this.record
        const at = this.marksAt
        // the daemon keeps nothing there
        if (!at) return
        this.marking = this.marking.then(() => markingAt(at, () => markRunChanges(this.vault, name, changes, trees))).catch(e => log('ai lines', e))
    }

    /** Bring every area up to now, and save when that changed the record. `extra` are tool calls
     *  that were open in the interval without a start being seen. The `last` one has no next
     *  interval to cover for it, so what it misses is tried once more and then said. */
    private async advance(extra: OpenTool[], last = false): Promise<void> {
        let dirty = false
        for (const st of [...this.areas]) {
            let r = await this.step(st, extra)
            dirty ||= r.changed
            if (last && (st.missing || (!r.ok && st.fails < MAX_FAILS))) {
                r = await this.step(st, extra)
                dirty ||= r.changed
            }
            const given = !r.ok && (last || st.fails >= MAX_FAILS)
            if (given) {
                this.areas = this.areas.filter(a => a !== st)
                await st.snaps.close()
            }
            if (given || (last && st.missing)) {
                this.record.unrecorded = 'failed'
                dirty = true
            }
        }
        if (!dirty || last) return // the final record is written by finish()
        const saved = this.persist().catch(e => log('record', e))
        // a save that hangs must not hold the tool call; the next one waits for it
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<void>(res => (timer = setTimeout(res, this.limitMs)))
        await Promise.race([saved, late])
        clearTimeout(timer)
    }
}

const noop = (record: RunRecord, vault: string): RunRecorder => ({
    id: record.id,
    toolStarted: async () => {},
    toolFinished: async () => {},
    finish: async () => {
        record.endedAt = new Date().toISOString()
        try {
            await writeRun(join(vault, '.daemon'), record)
            return { run: record.id, files: 0 }
        } catch (e) {
            log('final record', e)
            return undefined
        }
    },
})

/**
 * Start recording a run in `vault`. Never throws: a vault with no repo (or none with a commit) gets
 * a record marked `unrecorded: 'no-repo'`, one whose repo git cannot snapshot `'failed'`, and a
 * recorder that does nothing.
 */
export async function startRunRecorder(
    vault: string,
    opts: {
        kind: RunKind
        name: string
        /** Default `GIT_LIMIT_MS`. */
        gitLimitMs?: number
        /** What such a command writes is the run's, as is all that a session does. Default: none is known to be one. */
        isOfSession?: IsOfSession
    },
): Promise<RunRecorder> {
    const record: RunRecord = {
        v: 1,
        id: newRunId(),
        kind: opts.kind,
        name: opts.name,
        startedAt: new Date().toISOString(),
        files: [],
        others: [],
    }
    const rec = new Recording(vault, record, opts.gitLimitMs ?? GIT_LIMIT_MS, opts.isOfSession)
    let state: Awaited<ReturnType<Recording['begin']>> = 'failed'
    try {
        recordingStarted(vault, record.id)
        state = await rec.begin()
    } catch (e) {
        log('start', e)
    }
    if (state !== 'ok') {
        record.unrecorded = state
        try {
            recordingEnded(vault, record.id)
        } catch {
            /* nothing was recording */
        }
        try {
            await writeRun(join(vault, '.daemon'), record)
        } catch (e) {
            log('record', e)
        }
        return noop(record, vault)
    }
    try {
        await writeRun(join(vault, '.daemon'), record)
    } catch (e) {
        log('record', e)
    }
    return {
        id: record.id,
        toolStarted: (key, t) => rec.toolStarted(key, t),
        toolFinished: (key, t) => rec.toolFinished(key, t),
        finish: () => rec.finish(),
        marked: () => rec.marked(),
    }
}
