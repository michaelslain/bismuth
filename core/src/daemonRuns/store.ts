// core/src/daemonRuns/store.ts
// Where a daemon run's record and the file contents it names live. A record is one JSON file under
// `<daemon dir>/logs/runs`; the contents are git blobs in the area's own repo, kept reachable by one
// small pin commit per run (a ref under refs/bismuth), so `git gc` never drops a before or after.

import { existsSync } from 'node:fs'
import { readFile, readdir, rm } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { replaceHere } from '../atomicWrite'
import { atChecked, makeFolderFor } from '../checkedWrite'
import { makeHeld, refuseLinkToNothing } from '../heldFolder'
import { movedMeanwhile } from '../outsideWrite'
import { isSamePlace } from '../samePlace'
import { standIn } from '../standIn'
import { isInLinkedDaemon } from '../strayLink'
import { leadsTo } from '../visibility'
import { gitEnv, gitSetup, snapshotsLeaveFolder } from '../backup'
import { recordingActive } from './userWrites'
import type { RunArea, RunRecord } from './types'

const ID_RE = /^[a-z0-9-]+$/
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const REF_PREFIX = 'refs/bismuth/run-'
const DAY_MS = 86_400_000

/** `<daemonDir>/logs/runs`, where each run's record `<id>.json` lives. */
export function runsDir(daemonDir: string): string {
    return join(daemonDir, 'logs', 'runs')
}

/** A new run id: sortable by start time, `[a-z0-9-]+`. */
export function newRunId(): string {
    const t = Date.now().toString(36).padStart(9, '0')
    // 10 random base-36 digits: ids minted in one millisecond, by this process or another, never meet
    const r = Array.from(crypto.getRandomValues(new Uint8Array(10)), b => (b % 36).toString(36)).join('')
    return `${t}-${r}`
}

/** The start time an id was minted at (ms), or null for an id that is not ours. */
function idTime(id: string): number | null {
    const m = /^([0-9a-z]{9})-/.exec(id)
    if (!m) return null
    const n = parseInt(m[1]!, 36)
    return Number.isFinite(n) ? n : null
}

/** Write a record atomically: a temp file in the same folder, then a rename. `may` as in {@link inRuns}, for a record that
 *  is there already. */
export async function writeRun(daemonDir: string, r: RunRecord, may?: (real: string) => boolean): Promise<void> {
    if (!ID_RE.test(r.id)) throw new Error(`invalid run id: ${r.id}`)
    if (!may) makeRuns(daemonDir)
    inRuns(daemonDir, `${r.id}.json`, at => replaceHere(at, JSON.stringify(r)), may)
}

/** The folder of the records in a `.daemon` that the person keeps elsewhere as a whole; undefined in any other. */
const linkedRuns = (daemonDir: string): string | undefined =>
    isInLinkedDaemon(dirname(daemonDir), join(runsDir(daemonDir), 'x')) ? join(leadsTo(daemonDir), relative(daemonDir, runsDir(daemonDir))) : undefined

/** Makes the folder of the records, where {@link inRuns} works. */
export function makeRuns(daemonDir: string): void {
    const file = join(runsDir(daemonDir), 'x')
    const folder = linkedRuns(daemonDir)
    if (folder === undefined) return makeFolderFor(file, { replaces: true, own: true })
    refuseLinkToNothing(dirname(file))
    makeHeld(folder, () => movedMeanwhile(file))
}

/** Has `work`, which must not wait for anything, change the file `name` in the folder of the records. In a process that
 *  works for an agent that is done where the write was checked to land. A `.daemon` that the person keeps elsewhere as a
 *  whole needs no yes. With `may`, the work is done standing in the folder, once that says yes to its real place. */
export function inRuns<T>(daemonDir: string, name: string, work: (at: string) => T, may?: (real: string) => boolean): T {
    const file = join(runsDir(daemonDir), name)
    const folder = linkedRuns(daemonDir)
    if (folder !== undefined) {
        const done = standIn(folder, real => (isSamePlace(real, folder) && (!may || may(real)) ? { result: work(name) } : undefined))
        if (!done) throw movedMeanwhile(file)
        return done.result
    }
    return atChecked(file, { replaces: true, own: true }, (at, stands) => {
        if (!may) return work(at)
        const done = standIn(stands ? '.' : dirname(at), real => (may(real) ? { result: work(name) } : undefined))
        if (!done) throw movedMeanwhile(file)
        return done.result
    })
}

const isBlobId = (v: unknown): boolean => v === null || (typeof v === 'string' && SHA_RE.test(v))

const isRunFiles = (v: unknown): boolean =>
    Array.isArray(v) &&
    v.every(
        f =>
            f &&
            typeof f.path === 'string' &&
            (f.area === 'vault' || f.area === 'memory') &&
            Array.isArray(f.edits) &&
            f.edits.every(
                (e: unknown) =>
                    !!e &&
                    typeof e === 'object' &&
                    isBlobId((e as { before?: unknown }).before) &&
                    isBlobId((e as { after?: unknown }).after),
            ),
    )

const isUndone = (u: any): boolean =>
    typeof u?.at === 'string' &&
    isRunFiles(u.files) &&
    [u.earlier, u.redoing].every(l => l === undefined || (Array.isArray(l) && l.every((k: any) => typeof k === 'string'))) &&
    (u.left === undefined ||
        (Array.isArray(u.left) &&
            u.left.every((l: any) => typeof l?.path === 'string' && typeof l.reason === 'string')))

/** A run's record, or null for a bad id, a missing file or one that does not parse as a record. */
export async function readRun(daemonDir: string, id: string): Promise<RunRecord | null> {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null
    try {
        const o = JSON.parse(await readFile(join(runsDir(daemonDir), `${id}.json`), 'utf8'))
        if (!o || o.v !== 1 || o.id !== id) return null
        if (typeof o.name !== 'string' || typeof o.startedAt !== 'string') return null
        if (!isRunFiles(o.files) || !isRunFiles(o.others)) return null
        if (o.undone !== undefined && !isUndone(o.undone)) return null
        return o as RunRecord
    } catch {
        return null
    }
}

/** The folder of the area's own git repo. `memory` is its own repo inside the vault. */
export function areaRoot(vault: string, area: RunArea): string {
    return area === 'memory' ? join(vault, '.daemon', 'memory') : vault
}

export type GitResult = { code: number; out: Uint8Array }

/** The calls for which git may run a program that the folder's own config names: a hook, or a filter for files on the disk. */
const RUNS_PROGRAMS = new Set(['update-ref', 'fast-import', '--stdin-paths'])

/** One git call in `root`, under the sanitized environment. Never throws on a non-zero exit. */
export async function gitRaw(
    root: string,
    args: string[],
    opts: {
        stdin?: Uint8Array | string
        env?: Record<string, string | undefined>
        /** Default 60 s. A call cut off here reads as a failed one. */
        timeoutMs?: number
    } = {},
): Promise<GitResult> {
    const proc = Bun.spawn(['git', '-C', root, ...args], {
        env: { ...gitEnv(args.some(a => RUNS_PROGRAMS.has(a)) ? root : undefined), ...opts.env } as Record<string, string>,
        stdin: opts.stdin === undefined ? 'ignore' : Buffer.from(opts.stdin),
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: opts.timeoutMs ?? 60_000,
    })
    const [out, , code] = await Promise.all([
        new Response(proc.stdout).arrayBuffer(),
        new Response(proc.stderr).arrayBuffer(),
        proc.exited,
    ])
    return { code, out: new Uint8Array(out) }
}

const text = (r: GitResult): string => new TextDecoder().decode(r.out).trim()

/** Whether the area has a repo of its own with at least one commit, whose `.git` does not lead out of
 *  it. A folder with no `.git` of its
 *  own does not count, even inside another repo: git would answer for the outer one. */
export async function areaRepoReady(vault: string, area: RunArea): Promise<boolean> {
    const root = areaRoot(vault, area)
    if (!existsSync(join(root, '.git')) || (await snapshotsLeaveFolder(root)) !== null) return false
    const r = await gitRaw(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    return r.code === 0 && text(r) !== ''
}

function checkSha(sha: string): void {
    if (!SHA_RE.test(sha)) throw new Error(`invalid object id: ${sha}`)
}

// A machine-wide autocrlf setting must not change what a record's bytes mean.
const NO_CRLF = ['-c', 'core.autocrlf=false']

/** The bytes of a blob in the area's repo, as git stores them. */
export async function readBlob(vault: string, area: RunArea, sha: string): Promise<Uint8Array> {
    checkSha(sha)
    const r = await gitRaw(areaRoot(vault, area), [...NO_CRLF, 'cat-file', 'blob', sha])
    if (r.code !== 0) throw new Error(`blob ${sha} is not in the ${area} repo`)
    return r.out
}

/** What a call that runs `path`'s smudge filter needs: the environment, and the `-c` that makes git
 *  fail when the filter does. Without it a filter that is not marked `required` fails silently and git
 *  hands back the stored form (a pointer, a cipher text). Throws when the filter is a program that only
 *  the folder's own config names: it is not run, and the stored form may not be the file's. */
async function strictFilter(
    root: string,
    path: string,
): Promise<{ args: string[]; env: Record<string, string | undefined> }> {
    const attr = await gitRaw(root, ['check-attr', '-z', 'filter', '--', path])
    if (attr.code !== 0) throw new Error(`could not read the git attributes of ${path}`)
    const name = new TextDecoder().decode(attr.out).split('\0')[2] ?? ''
    const { env, programs } = gitSetup(root)
    if (name === 'unspecified' || name === 'unset' || name === 'set') return { args: [], env }
    const own = (key: string) =>
        key.startsWith(`filter.${name}.`) || (name === 'lfs' && key.startsWith('lfs.extension.'))
    if (programs.blocked.some(own)) throw new Error(`the filter ${name} of ${path} is not run`)
    for (const key of ['smudge', 'process']) {
        const r = await gitRaw(root, ['config', '--get', `filter.${name}.${key}`], { env })
        if (r.code === 0 && text(r) !== '') return { args: ['-c', `filter.${name}.required=true`], env }
    }
    return { args: [], env } // no filter program: git stores and checks out the bytes as they are
}

/** A blob a snapshot recorded for `path` (relative to the area), as the bytes the file had on disk:
 *  a snapshot stores a file's filtered form (git-lfs, git-crypt). Throws when the filter fails. */
export async function readFileBlob(
    vault: string,
    area: RunArea,
    path: string,
    sha: string,
): Promise<Uint8Array> {
    checkSha(sha)
    const root = areaRoot(vault, area)
    const { args, env } = await strictFilter(root, path)
    const r = await gitRaw(root, [...NO_CRLF, ...args, 'cat-file', '--filters', `--path=${path}`, sha], { env })
    if (r.code !== 0) throw new Error(`blob ${sha} could not be read as ${path} in the ${area} repo`)
    if (args.length === 0) return r.out
    // a filter leaves what it did not store as it is
    if (Buffer.from(r.out).equals(await readBlob(vault, area, sha))) return r.out
    // Stored while the filter did not run, the blob is the file itself, and the filter has now changed
    // it: only bytes that are stored as this blob again are the file's.
    const again = await gitRaw(root, [...NO_CRLF, ...args, 'hash-object', '--stdin', `--path=${path}`], {
        env,
        stdin: r.out,
    })
    if (text(again) !== sha) throw new Error(`blob ${sha} was not stored through the filter of ${path}`)
    return r.out
}

/** Store bytes as a blob in the area's repo and return its id. */
export async function writeBlob(vault: string, area: RunArea, bytes: Uint8Array): Promise<string> {
    const root = areaRoot(vault, area)
    const leaves = await snapshotsLeaveFolder(root)
    if (leaves !== null) throw new Error(`could not store a blob: ${leaves}`)
    const r = await gitRaw(root, ['hash-object', '-w', '--stdin'], { stdin: bytes })
    const sha = text(r)
    if (r.code !== 0 || !SHA_RE.test(sha)) throw new Error('could not store a blob')
    return sha
}

const PIN_ENV = {
    GIT_AUTHOR_NAME: 'bismuth',
    GIT_AUTHOR_EMAIL: 'bismuth@local',
    GIT_COMMITTER_NAME: 'bismuth',
    GIT_COMMITTER_EMAIL: 'bismuth@local',
}

/** Every blob id a record names, per area. */
function blobsByArea(r: RunRecord): Map<RunArea, Set<string>> {
    const out = new Map<RunArea, Set<string>>()
    const take = (files: RunRecord['files'] | undefined) => {
        for (const f of files ?? [])
            for (const e of f.edits)
                for (const sha of [e.before, e.after]) {
                    if (!sha) continue
                    if (!out.has(f.area)) out.set(f.area, new Set())
                    out.get(f.area)!.add(sha)
                }
    }
    take(r.files)
    take(r.others)
    take(r.undone?.files)
    return out
}

/** The ids among `shas` that are blobs in `root`'s repo. */
async function presentBlobs(root: string, shas: string[]): Promise<string[]> {
    if (shas.length === 0) return []
    const r = await gitRaw(root, ['cat-file', '--batch-check'], { stdin: `${shas.join('\n')}\n` })
    if (r.code !== 0) throw new Error('could not look the blobs up')
    return text(r)
        .split('\n')
        .map(l => l.split(' '))
        .filter(([sha, type]) => type === 'blob' && SHA_RE.test(sha ?? ''))
        .map(([sha]) => sha!)
}

/** Make every blob the record names reachable from `refs/bismuth/run-<id>` in its repo: one commit
 *  whose tree only lists the blobs, so the ref does not hold the rest of the vault. Replaces the
 *  previous pin of the same run. A blob the repo does not have (its `.git` was made anew) is left
 *  out: the files that need it are unreadable, the others can still be put back. */
export async function pinRun(vault: string, r: RunRecord): Promise<void> {
    if (!ID_RE.test(r.id)) throw new Error(`invalid run id: ${r.id}`)
    for (const [area, blobs] of blobsByArea(r)) {
        if (!(await areaRepoReady(vault, area))) continue
        const root = areaRoot(vault, area)
        for (const sha of blobs) checkSha(sha)
        const present = await presentBlobs(root, [...blobs].sort())
        if (present.length === 0) continue
        const lines = present.map(sha => `100644 blob ${sha}\t${sha}\n`).join('')
        const tree = await gitRaw(root, ['mktree'], { stdin: lines })
        if (tree.code !== 0) throw new Error(`could not pin run ${r.id} in the ${area} repo`)
        const commit = await gitRaw(root, ['commit-tree', text(tree), '-m', `run ${r.id}`], {
            env: PIN_ENV,
        })
        if (commit.code !== 0) throw new Error(`could not pin run ${r.id} in the ${area} repo`)
        const ref = await gitRaw(root, ['update-ref', `${REF_PREFIX}${r.id}`, text(commit)])
        if (ref.code !== 0) throw new Error(`could not pin run ${r.id} in the ${area} repo`)
    }
}

/** The blob ids the run's pin holds in the area's repo; none where it has no pin. */
export async function pinnedBlobs(vault: string, area: RunArea, id: string): Promise<Set<string>> {
    if (!ID_RE.test(id) || !(await areaRepoReady(vault, area))) return new Set()
    const r = await gitRaw(areaRoot(vault, area), ['ls-tree', `${REF_PREFIX}${id}`])
    return new Set(r.code === 0 ? text(r).split('\n').map(line => line.split('\t')[1] ?? '') : [])
}

async function runPinRefs(root: string): Promise<string[]> {
    // a for-each-ref pattern matches whole path components, so ask for the folder and filter
    const r = await gitRaw(root, ['for-each-ref', '--format=%(refname)', 'refs/bismuth/'])
    return r.code === 0
        ? text(r)
              .split('\n')
              .filter(ref => ref.startsWith(REF_PREFIX))
        : []
}

/** Remove the records and pins of runs older than `keepDays`. A run still recording is never
 *  touched, and neither is one whose age cannot be read. */
export async function pruneRuns(vault: string, keepDays: number): Promise<void> {
    const cutoff = Date.now() - keepDays * DAY_MS
    const daemonDir = join(vault, '.daemon')
    const dir = runsDir(daemonDir)
    const dropped = new Set<string>()
    let names: string[] = []
    try {
        names = await readdir(dir)
    } catch {
        /* no runs folder: nothing to prune records of */
    }
    for (const name of names) {
        const m = /^([a-z0-9-]+)\.json$/.exec(name)
        if (!m) continue
        const id = m[1]!
        if (recordingActive(vault, id)) continue
        const rec = await readRun(daemonDir, id)
        const stamp = rec ? Date.parse(rec.endedAt ?? rec.startedAt) : idTime(id)
        if (stamp === null || !Number.isFinite(stamp) || stamp >= cutoff) continue
        await rm(join(dir, name), { force: true })
        await rm(join(dir, `${id}.done`), { force: true, recursive: true })
        dropped.add(id)
    }
    for (const area of ['vault', 'memory'] as const) {
        if (!(await areaRepoReady(vault, area))) continue
        const root = areaRoot(vault, area)
        for (const ref of await runPinRefs(root)) {
            const id = ref.slice(REF_PREFIX.length)
            if (recordingActive(vault, id)) continue
            // A pin whose record is gone (or was just removed) goes once the id's own age says so.
            const hasRecord = !dropped.has(id) && existsSync(join(dir, `${id}.json`))
            const t = idTime(id)
            if (hasRecord || (!dropped.has(id) && (t === null || t >= cutoff))) continue
            await gitRaw(root, ['update-ref', '-d', ref])
        }
    }
}

/** How many files a run's view or undo reads at once. */
export const poolSize = (): number => Math.max(2, Math.min(6, cpus().length - 1))
