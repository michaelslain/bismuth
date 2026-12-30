// core/src/daemonRuns/undo.ts
// Put a daemon run's file changes back, and redo them. This code overwrites, moves and deletes a
// person's notes, so the one rule is: when it is not sure, the file stays as it is and is reported.
//
// A file is reversed by walking the run's edits newest first. Each edit says "this file went from
// `before` to `after`": if the file is at `after` it becomes `before`; if it is already at `before`
// there is nothing to do; otherwise the person changed it since, and the two changes are merged
// three ways (base `after`, ours what is there, theirs `before`). A conflict, a binary file or a
// file the run created and the person edited leaves the WHOLE file untouched.
//
// Order of a put back: work out every file's target, store the bytes it is leaving and the bytes it
// is writing as blobs, record that plan in `undone.files` (pinned, flagged `applying`), and only
// then touch the first file. A redo is the same reversal over `undone.files`. A put back that was
// cut short is run again: files already at their target, and files it has to leave this time, keep
// their plan entry, so redo still restores everything or says what it cannot. Each file is noted beside
// the record once it is done (`<id>.done`), and the next try leaves it, whatever the person did with it since.
//
// Files the record does not name: a file's sidecars (ink, the companion note of a PDF or image, an
// inbox page's state) belong to the person. Recorded sidecars are put back first, on their own
// entries; one still beside the file after that stops a delete, travels with a move when its new
// path is free, and stops the move when it is not. Nothing of theirs is replaced or trashed.
//
// A file the run moved is in the record twice, gone from one path and added at another. The two are
// decided together, so a put back never leaves a second copy: the file moves back as it is now, the
// person's edits with it, or both ends stay as they are.

import {
    lstat,
    mkdtemp,
    readFile,
    readdir,
    realpath,
    rm,
    rmdir,
    writeFile,
} from 'node:fs/promises'
import { closeSync, constants, existsSync, fchmodSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { renameWithRetrySync } from '../atomicWrite'
import { atChecked, makeFolderFor, openAt, removeChecked } from '../checkedWrite'
import { mapWithConcurrency } from '../concurrency'
import { pidAlive } from '../daemonState'
import { AppError } from '../error'
import { FileInTheWay, makeHeld } from '../heldFolder'
import { holdNote } from '../noteWriteLock'
import { DAEMON_PAGE_RE } from '../daemonPages'
import { binaryForCompanion } from '../fileKinds'
import { renameInVault, sidecarPairs, trashName } from '../files'
import { noteTrashed } from '../trashOrigins'
import { finishOwed } from '../linkFix/moveLinks'
import { getFileAccess } from '../fileAccess'
import { plansFollow, type MovedBack, type MovedFile } from '../planMove'
import { wasMoved } from '../linkFix/moveStore'
import { owe } from '../linkFix/owedMoves'
import { checkOutsideWrite } from '../outsideWrite'
import { manifestKey, movedSyncPairs, readManifest } from '../gcal/manifest'
import { deleteEntrySynced, deleteHeldEntrySynced, moveEntrySynced } from '../gcal/moveSynced'
import { isSamePlace } from '../samePlace'
import { leadsTo } from '../visibility'
import { appendHere, mayCommandWriteIn } from '../daemonFolders'
import { unknownFolder } from '../keptFolder'
import { daemonPlaceKind } from '../strayLink'
import { areaRoot, gitRaw, inRuns, pinRun, poolSize, readBlob, readFileBlob, readRun, runsDir, writeBlob, writeRun } from './store'
import { noteDefinition } from '../definitionNotes'
import { beginUserWrite, recordingActive } from './userWrites'
import { vaultPathOf } from './writePaths'
import type { LeftReason, RunFile, RunRecord, UndoResult } from './types'

type Bytes = Uint8Array
/** What is on disk at a path: its bytes, or null when nothing is there. */
type Cur = Bytes | null

/** Test seam: called after each file of a put back or redo is written (1 for the first). A throw
 *  there is one killed halfway. Never set outside tests. */
export const undoHooks: { afterFile?: (n: number) => void | Promise<void> } = {}

const same = (a: Cur, b: Cur): boolean =>
    a === null || b === null ? a === b : Buffer.from(a).equals(Buffer.from(b))

const conflict = (message: string) => new AppError('ECONFLICT', message, 409)

// -- paths ------------------------------------------------------------------------------------

class Unreadable extends Error {}

/** The `/`-separated segments of a record's path, or null when it could name something outside the
 *  area (an absolute path, `..`, an empty or NUL-bearing part) or a repo's `.git`, nested ones too. */
function segmentsOf(path: string): string[] | null {
    if (typeof path !== 'string' || path === '' || path.includes('\0')) return null
    const segs = path.split('/')
    if (segs.some(s => s === '' || s === '.' || s === '..')) return null
    if (segs.some(s => s.toLowerCase() === '.git')) return null
    return segs
}

/** A file on disk: its bytes and its identity (two spellings of one name share it). */
type Found = { bytes: Bytes; id: string }
const bytesOf = (f: Found | null): Cur => f?.bytes ?? null

/** What is at `segs` under `root`: never follows a symlink, throws Unreadable on one (in the path
 *  or at the end), on a directory where a file belongs, or on a file where a folder belongs. */
async function inspect(root: string, segs: string[]): Promise<Found | null> {
    let p = root
    for (let i = 0; i < segs.length; i++) {
        p = join(p, segs[i]!)
        let st
        try {
            st = await lstat(p)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw new Unreadable()
        }
        if (st.isSymbolicLink()) throw new Unreadable()
        if (i < segs.length - 1) {
            if (!st.isDirectory()) throw new Unreadable()
            continue
        }
        if (!st.isFile()) throw new Unreadable()
        try {
            return { bytes: new Uint8Array(await readFile(p)), id: `${st.dev}:${st.ino}` }
        } catch {
            throw new Unreadable()
        }
    }
    return null
}

/** Whether anything is at a vault-relative path, a dangling symlink included. */
async function present(vault: string, rel: string): Promise<boolean> {
    try {
        await lstat(join(vault, rel))
        return true
    } catch (e) {
        // a sidecar's name can be longer than a disk takes, and then there is none
        return !['ENOENT', 'ENAMETOOLONG'].includes((e as NodeJS.ErrnoException).code ?? '')
    }
}

/** Remove `dir` and its parents up to (not including) `root` while they are empty. A folder older
 *  than the run (`since`, ms) is the person's, so it stays even when empty. */
async function pruneEmptyDirs(root: string, dir: string, since: number): Promise<void> {
    let d = dir
    while (d.length > root.length && d.startsWith(root)) {
        try {
            const born = (await lstat(d)).birthtimeMs
            if (born > 0 && born < since) return
            await rmdir(d)
        } catch {
            return // not empty, or not ours to remove
        }
        d = dirname(d)
    }
}

// -- three-way merge --------------------------------------------------------------------------

const isBinary = (b: Bytes): boolean => b.includes(0)

/** Merge `theirs` into `ours` from `base` line by line. Null on a conflict or a binary file: no
 *  marker text is ever produced. Throws when git cannot run the merge at all. */
async function mergeThree(root: string, base: Bytes, ours: Bytes, theirs: Bytes): Promise<Bytes | null> {
    if (isBinary(base) || isBinary(ours) || isBinary(theirs)) return null
    const dir = await mkdtemp(join(tmpdir(), 'bismuth-merge-'))
    try {
        await Promise.all([
            writeFile(join(dir, 'ours'), ours),
            writeFile(join(dir, 'base'), base),
            writeFile(join(dir, 'theirs'), theirs),
        ])
        const r = await gitRaw(root, [
            'merge-file',
            '-p',
            '-L',
            'current',
            '-L',
            'run',
            '-L',
            'before',
            join(dir, 'ours'),
            join(dir, 'base'),
            join(dir, 'theirs'),
        ])
        if (r.code === 0) return r.out
        if (r.code > 0 && r.code < 128) return null // that many conflicts
        throw new Unreadable()
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
}

// -- planning ---------------------------------------------------------------------------------

type Step =
    | { kind: 'already' }
    | { kind: 'left'; reason: LeftReason }
    | { kind: 'write'; target: Bytes }
    | { kind: 'trash' }
    /** This file's bytes move to `to`, a path where nothing is now. */
    | { kind: 'move'; to: Item }
    /** The path a `move` lands on; done by its partner. */
    | { kind: 'receives'; from: Item }

type Item = {
    /** Its place in the plan; names its temp file. */
    n: number
    file: RunFile
    /** Vault-relative: a memory file reads `.daemon/memory/<path>`. */
    rel: string
    /** `rel` as the disk spells it now: a file renamed by case only keeps its recorded spelling. */
    disk: string
    root: string
    segs: string[] | null
    cur: Cur
    /** The identity of the file `cur` was read from. */
    id: string | null
    /** The edit to reverse in place of the recorded one: a rename by case that also changed it. */
    edited?: RunFile
    /** The other end of a file the run moved: its old path for the new one, and back. */
    mate?: Item
    /** Where the file at this path was before the run moved and changed it, for one that a put back takes away. */
    was?: Item
    /** The file whose text this one began with, by the record: the tasks in it are that file's tasks. */
    began?: Item
    step: Step
    /** The caller's `skip` keeps this file as it is: it is counted, and named in no list. */
    skipped?: boolean
    /** Sidecars of the person's that travelled with a move, both ends. */
    carried?: string[]
    /** Set once the step ran. */
    done?: boolean
}

const keyOf = (f: RunFile): string => `${f.area}\0${f.path}`

type Blobs = (f: RunFile, sha: string | null) => Promise<Cur>

/** Reads through `load`, once per blob and file. */
function blobReader(load: (f: RunFile, sha: string) => Promise<Bytes>): Blobs {
    const cache = new Map<string, Promise<Bytes>>()
    return async (f, sha) => {
        if (sha === null) return null
        const k = `${keyOf(f)}\0${sha}`
        let p = cache.get(k)
        if (!p) {
            p = load(f, sha)
            cache.set(k, p)
        }
        return p
    }
}

/** Where reversing `f`'s edits leaves a file that now holds `cur`; or why it is left alone. */
async function reverseOne(
    vault: string,
    blob: Blobs,
    f: RunFile,
    cur: Cur,
): Promise<{ target: Cur } | { left: LeftReason }> {
    let c = cur
    for (let i = f.edits.length - 1; i >= 0; i--) {
        const e = f.edits[i]!
        const after = await blob(f, e.after)
        const before = await blob(f, e.before)
        if (same(c, after)) {
            c = before
            continue
        }
        if (same(c, before)) continue // this edit is already reversed
        // The person changed the file since.
        if (c === null) return { left: 'edited' } // they deleted it: their delete stands
        if (after === null) return { left: 'exists' } // the run deleted it; something is there now
        if (before === null) return { left: 'edited' } // the run created it; they edited it
        const merged = await mergeThree(areaRoot(vault, f.area), after, c, before)
        if (merged === null) return { left: 'conflict' }
        c = merged
    }
    return { target: c }
}

const foldName = (s: string): string => s.normalize('NFC').toLowerCase()
const lastOf = (it: Item): string => it.segs![it.segs!.length - 1]!

/** Two spellings of one name (`Draft.md`, `draft.md`) that are the same file, as on a disk that
 *  ignores case. A folder spelled two ways does not count: renaming it would move other files. */
const isTwin = (a: Item, b: Item): boolean =>
    a !== b &&
    a.id !== null &&
    a.id === b.id &&
    a.segs!.length === b.segs!.length &&
    a.segs!.slice(0, -1).every((s, i) => s === b.segs![i]) &&
    lastOf(a) !== lastOf(b) &&
    foldName(lastOf(a)) === foldName(lastOf(b))

const CHAR_WORDS = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}'
/** A word, or one character of a script that is written without spaces. */
const WORD_RE = new RegExp(`[${CHAR_WORDS}]|[\\p{L}\\p{N}\\p{M}]+`, 'gu')

/** The different words of a text, or null for bytes that are not text. */
function wordsOf(b: Bytes): Set<string> | null {
    if (isBinary(b)) return null
    try {
        return new Set(new TextDecoder('utf-8', { fatal: true }).decode(b).match(WORD_RE) ?? [])
    } catch {
        return null
    }
}

/** How much two texts share: most of the one's words, most of the other's. */
function shareWords(a: Set<string>, b: Set<string>): { ofA: boolean; ofB: boolean } {
    let n = 0
    for (const w of a) if (b.has(w)) n++
    return { ofA: n > 0 && n * 2 >= a.size, ofB: n > 0 && n * 2 >= b.size }
}

/** Whether `now` still reads as `was`, edited, and not as some other file put at its path: most of
 *  the old words are there, or most of what is there is old. Two binary files cannot be told apart. */
function holdsSome(was: Bytes, now: Bytes): boolean {
    const a = wordsOf(was)
    const b = wordsOf(now)
    if (!a || !b) return !a && !b
    if (a.size === 0) return true
    const s = shareWords(a, b)
    return s.ofA || s.ofB
}

/** Both ends of a move stay as they are, and both are reported: the log has a row for each. */
function stay(x: Item, y: Item, reason: LeftReason): void {
    y.step = { kind: 'left', reason }
    x.step = { kind: 'left', reason }
}

const onlyEdit = (it: Item) => (it.file.edits.length === 1 ? it.file.edits[0]! : null)
const tail = (it: Item, n: number): string => it.segs!.slice(it.segs!.length - n).join('/')

type Move = { x: Item; y: Item; sure: boolean }

/** The moves the run made: one file gone (`x`), another added with the same bytes (`y`). The surest
 *  match first: the same file under another case, then the longest shared end of the path, then the
 *  bytes alone. `sure` is false when the same bytes fit more than one way. */
async function matchMoves(ok: Item[], untouched: Set<Item>, blob: Blobs): Promise<Move[]> {
    type Group = { xs: Item[]; ys: Item[] }
    const groups = new Map<string, Group>()
    const groupOf = (it: Item, sha: string): Group => {
        const k = `${it.file.area}\0${sha}`
        const g = groups.get(k) ?? { xs: [], ys: [] }
        groups.set(k, g)
        return g
    }
    for (const it of ok) {
        const e = onlyEdit(it)
        if (e?.before && e.after === null) groupOf(it, e.before).xs.push(it)
        else if (e?.after && e.before === null) groupOf(it, e.after).ys.push(it)
    }
    const out: Move[] = []
    const rank = (y: Item) => (untouched.has(y) ? 0 : y.cur !== null ? 1 : 2)
    for (let { xs, ys } of groups.values()) {
        if (xs.length === 0 || ys.length === 0) continue
        const pair = (x: Item, y: Item, sure: boolean) => {
            out.push({ x, y, sure })
            x.mate = y
            y.mate = x
        }
        for (const y of ys) {
            const x = xs.find(g => !g.mate && isTwin(g, y))
            if (x) pair(x, y, true)
        }
        ys.sort((a, b) => rank(a) - rank(b))
        xs.sort((a, b) => Number(a.cur !== null) - Number(b.cur !== null))
        for (let n = Math.max(...ys.map(y => y.segs!.length)); n >= 0; n--) {
            xs = xs.filter(x => !x.mate)
            ys = ys.filter(y => !y.mate)
            if (xs.length === 0 || ys.length === 0) break
            if (n === 0) {
                // Two blank files under different names are no sign of a move.
                const was = await blob(ys[0]!.file, onlyEdit(ys[0]!)!.after).catch(() => null)
                if (was === null || wordsOf(was)?.size === 0) ys = ys.filter(y => untouched.has(y))
            }
            const ends = new Map<string, Group>()
            for (const [side, list] of [['xs', xs], ['ys', ys]] as const)
                for (const it of list) {
                    if (it.segs!.length < n) continue
                    const k = tail(it, n)
                    const g = ends.get(k) ?? { xs: [], ys: [] }
                    ends.set(k, g)
                    g[side].push(it)
                }
            for (const g of ends.values())
                for (let i = 0; i < Math.min(g.xs.length, g.ys.length); i++)
                    pair(g.xs[i]!, g.ys[i]!, g.xs.length === 1 && g.ys.length === 1)
        }
    }
    return out
}

/** Decide the files the run moved, both ends at once. Put back as a move, so the person's edits, a
 *  synced base's sync state and the sidecars go along. Returns the items it decided. */
async function pairRenames(vault: string, ok: Item[], blob: Blobs): Promise<Set<Item>> {
    const decided = new Set<Item>()
    const untouched = new Set<Item>()
    const goneBytes = new Set(ok.map(it => (onlyEdit(it)?.after === null ? onlyEdit(it)!.before : null)))
    await mapWithConcurrency(
        ok.filter(y => y.cur !== null && onlyEdit(y)?.before === null && goneBytes.has(onlyEdit(y)!.after)),
        poolSize(),
        async y => {
            try {
                if (same(y.cur, await blob(y.file, onlyEdit(y)!.after))) untouched.add(y)
            } catch {
                /* decided on its own */
            }
        },
    )
    for (const { x, y, sure } of await matchMoves(ok, untouched, blob)) {
        const move = () => {
            y.step = { kind: 'move', to: x }
            x.step = { kind: 'receives', from: y }
        }
        if (x.id !== null && x.id === y.id) {
            if (!isTwin(x, y) || !untouched.has(y)) continue // one file: each name on its own
            const names = await readdir(dirname(join(x.root, ...x.segs!))).catch(() => [] as string[])
            const has = (it: Item) => names.some(n => n.normalize('NFC') === lastOf(it).normalize('NFC'))
            if (has(x) && !has(y)) x.step = y.step = { kind: 'already' }
            else move()
        } else if (x.cur === null && y.cur === null) {
            stay(x, y, 'moved') // moved on, or deleted: writing it back would undo that
        } else if (x.cur === null && untouched.has(y)) {
            move()
        } else {
            const was = await blob(y.file, onlyEdit(y)!.after).catch(() => null)
            if (was === null) continue
            if (y.cur === null) {
                // at its old path again (a put back that was cut short, or the person), or gone and
                // something else is there
                if (holdsSome(was, x.cur!)) x.step = y.step = { kind: 'already' }
                else stay(x, y, 'moved')
            } else if (x.cur !== null) {
                if (same(x.cur, was)) continue // it is back already; the one at the new path is spare
                stay(x, y, 'exists')
            } else if (!holdsSome(was, y.cur)) {
                stay(x, y, 'moved') // another file took the new path
            } else if (!sure || (y.file.area === 'vault' && movedSyncPairs(vault, y.disk, x.rel).length > 0)) {
                stay(x, y, 'edited')
            } else move()
        }
        decided.add(x).add(y)
    }
    return decided
}

/** Whether `y` began as the text `x` ended with, but for the links in it, which a move writes anew. */
async function sameButLinks(x: Item, y: Item, blob: Blobs): Promise<boolean> {
    const textOf = async (it: Item, sha: string | null) => {
        const bytes = await blob(it.file, sha).catch(() => null)
        return bytes && Buffer.from(bytes).toString('utf8').replace(/\[\[[^\]\n]*\]\]|\]\([^)\n]*\)/g, '')
    }
    const last = await textOf(x, x.file.edits[x.file.edits.length - 1]!.before)
    return !!last?.trim() && last === (await textOf(y, y.file.edits[0]!.after))
}

/** The files the run moved AND changed, or that someone edited in the middle of it: the two ends
 *  hold different bytes. The old text goes back at the old path only together with the delete at the
 *  new one, so whatever keeps the one end keeps the other. Which two belong together is read from
 *  the record: a try that was cut short and the next one must agree on it. */
async function tieChangedMoves(vault: string, ok: Item[], decided: Set<Item>, blob: Blobs): Promise<void> {
    const open = ok.filter(it => !decided.has(it) && it.file.edits.length > 0)
    const lastEdit = (it: Item) => it.file.edits[it.file.edits.length - 1]!
    const gone = open.filter(it => lastEdit(it).after === null && lastEdit(it).before !== null)
    const added = open.filter(it => it.file.edits[0]!.before === null && it.file.edits[0]!.after && lastEdit(it).after)
    if (gone.length === 0 || added.length === 0) return
    const words = new Map<Item, Set<string> | null>()
    const wordsAt = async (it: Item, sha: string | null) => {
        if (!words.has(it)) words.set(it, await blob(it.file, sha).then(b => b && wordsOf(b), () => null))
        return words.get(it)!
    }
    const taken = new Set<Item>()
    for (const y of added) {
        const first = y.file.edits[0]!.after
        let best: { x: Item; score: number; named: boolean } | null = null
        for (const x of gone) {
            if (taken.has(x) || x.file.area !== y.file.area || (x.id !== null && x.id === y.id)) continue
            const named = lastOf(x) === lastOf(y)
            const exact = lastEdit(x).before === first
            let score = exact ? 4 : 0
            if (named) score += 2
            if (!(named && exact)) {
                const a = await wordsAt(x, lastEdit(x).before)
                const b = await wordsAt(y, first)
                if (!a || !b || a.size === 0) {
                    if (!exact || a?.size === 0) continue // nothing to know it by
                } else {
                    const s = shareWords(a, b)
                    if (named ? !(s.ofA || s.ofB) : !(s.ofA && s.ofB)) continue
                }
            }
            if (!best || score > best.score) best = { x, score, named }
        }
        if (!best) continue
        const { x } = best
        taken.add(x)
        // two files that only share words, as from one template, are no move, and a link to one is none to the other
        const isLike = await sameButLinks(x, y, blob)
        const isMove = wasMoved(vault, x.rel, y.rel) || isLike
        // a put back that was cut short had done both ends
        const isDone = x.step.kind === 'already' && y.step.kind === 'already' && x.cur !== null && y.cur === null
        // daily notes differ in their links alone, and the tasks of one are not the other's
        const isSameText = isLike && lastEdit(x).before === first
        if ((isDone || y.step.kind === 'trash') && (wasMoved(vault, x.rel, y.rel) || isSameText)) y.began = x
        if (x.cur === null && y.cur === null) stay(x, y, 'moved')
        else if (y.step.kind === 'trash') {
            if (isMove || best.named) y.was = x
            if (x.step.kind === 'left') y.step = { kind: 'left', reason: x.step.reason }
            else if (x.step.kind === 'write' && x.cur === null) {
                x.mate = y
                y.mate = x
            }
        } else if (y.step.kind === 'left' && x.step.kind === 'write' && x.cur === null)
            x.step = { kind: 'left', reason: y.step.reason }
    }
}

/** The file a sidecar belongs to (`x.pdf.md.draw` belongs to `x.pdf.md`), or null for no sidecar. */
const ownerOf = (rel: string): string | null =>
    rel.endsWith('.draw') ? rel.slice(0, -'.draw'.length) : binaryForCompanion(rel)

/** Recorded ink and companion notes go where their file goes: a file that stays keeps them, one that
 *  moves back takes them along however much they were edited. */
function keepWithOwner(items: Item[]): void {
    const at = new Map(items.map(it => [it.rel, it]))
    for (const y of [...items].sort((a, b) => sidecarDepth(a.rel) - sidecarDepth(b.rel))) {
        const x = y.mate
        const owner = at.get(ownerOf(y.rel) ?? '')
        if (!x || !owner) continue
        if (owner.step.kind === 'left' && (y.step.kind === 'move' || isTiedWrite(x)))
            stay(x, y, owner.step.reason)
        else if (
            owner.step.kind === 'move' &&
            owner.step.to.rel === ownerOf(x.rel) &&
            y.step.kind === 'left' &&
            y.cur !== null &&
            x.cur === null
        ) {
            y.step = { kind: 'move', to: x }
            x.step = { kind: 'receives', from: y }
        }
    }
}

/** A rename by case only that also changed the file can read as one file gone and one added. It is
 *  one file, so its text goes back and it keeps the name it has. */
function foldRenamedEdits(ok: Item[], decided: Set<Item>): void {
    for (const y of ok) {
        const made = y.file.edits[0]
        if (decided.has(y) || y.file.edits.length !== 1 || made!.before !== null || !made!.after) continue
        const x = ok.find(
            g => !decided.has(g) && isTwin(g, y) && g.file.edits.length === 1 && g.file.edits[0]!.after === null,
        )
        const before = x?.file.edits[0]!.before
        if (!x || !before || before === made!.after) continue
        y.edited = { ...y.file, edits: [{ before, after: made!.after }] }
        x.step = { kind: 'already' }
        decided.add(x)
    }
}

/** A synced base the run renamed AND changed (or the person changed since) does not pair up. Its
 *  sync state sits at the new name, so writing the old one back would make a second base whose next
 *  sync duplicates every event. When a file to be written back holds rows linked at such a path,
 *  both stay as they are. */
function keepSyncedBases(vault: string, items: Item[]): void {
    const back = items.filter(
        (it): it is Item & { step: { kind: 'write'; target: Bytes } } =>
            it.step.kind === 'write' && it.cur === null && it.file.area === 'vault',
    )
    if (back.length === 0) return
    const { bases } = readManifest()
    for (const y of items) {
        if (y.cur === null || y.file.area !== 'vault' || (y.step.kind !== 'trash' && y.step.kind !== 'left')) continue
        const ids = Object.values(bases[manifestKey(vault, y.disk)]?.links ?? {}).map(l => l.bismuthId)
        if (ids.length === 0) continue
        for (const x of back) {
            const text = new TextDecoder().decode(x.step.target)
            if (!ids.some(id => text.includes(id))) continue
            ;(x as Item).step = { kind: 'left', reason: 'edited' }
            y.step = { kind: 'left', reason: 'edited' }
        }
    }
}

/** Every file's step. Reads each file as it is now; nothing is written. */
async function planFiles(vault: string, files: RunFile[], blob: Blobs): Promise<Item[]> {
    const items: Item[] = files.map((file, n) => ({
        n,
        file,
        rel: vaultPathOf(file),
        disk: vaultPathOf(file),
        root: areaRoot(vault, file.area),
        segs: segmentsOf(file.path),
        cur: null,
        id: null,
        step: { kind: 'left', reason: 'unreadable' },
    }))
    const readable = new Set<Item>()
    const top = await realpath(vault).catch(() => vault)
    await mapWithConcurrency(items, poolSize(), async it => {
        if (!it.segs) return
        try {
            const found = await inspect(it.root, it.segs)
            it.cur = bytesOf(found)
            it.id = found?.id ?? null
            if (found) {
                const spelled = relative(top, await realpath(join(it.root, ...it.segs))).split(sep).join('/')
                if (foldName(spelled) === foldName(it.rel)) it.disk = spelled
            }
            readable.add(it)
        } catch {
            /* stays unreadable */
        }
    })
    const ok = items.filter(it => readable.has(it))
    const decided = await pairRenames(vault, ok, blob)
    foldRenamedEdits(ok, decided)
    await mapWithConcurrency(
        ok.filter(it => !decided.has(it)),
        poolSize(),
        async it => {
            try {
                const r = await reverseOne(vault, blob, it.edited ?? it.file, it.cur)
                if ('left' in r) it.step = { kind: 'left', reason: r.left }
                else if (same(r.target, it.cur)) it.step = { kind: 'already' }
                else if (r.target === null) it.step = { kind: 'trash' }
                else it.step = { kind: 'write', target: r.target }
            } catch {
                it.step = { kind: 'left', reason: 'unreadable' }
            }
        },
    )
    // One file under two of the plan's names: trashing the one would take the other with it.
    for (const it of ok)
        if (it.step.kind === 'trash' && ok.some(o => o !== it && o.id === it.id))
            it.step = { kind: 'left', reason: 'exists' }
    keepSyncedBases(vault, items)
    await tieChangedMoves(vault, ok, decided, blob)
    keepWithOwner(items)
    return items
}

/** Keep as they are the files `skip` names, and whatever a put back decides together with one of
 *  them: the other end of a move, and the ink or companion note that moves with its file. Returns how
 *  many of them had something to put back. */
function leaveOut(vault: string, items: Item[], skip: Skip): number {
    const out = new Set(items.filter(it => skip(it.rel)))
    if (out.size === 0) return 0
    const at = new Map(items.map(it => [it.rel, it]))
    const tiedTo = (it: Item): (Item | undefined)[] => [
        it.mate,
        it.was,
        it.step.kind === 'move' ? it.step.to : it.step.kind === 'receives' ? it.step.from : undefined,
    ]
    let size = 0
    while (size !== out.size) {
        size = out.size
        for (const it of items) {
            const moves = it.step.kind === 'move' || it.step.kind === 'receives'
            const owner = moves ? at.get(ownerOf(it.rel) ?? '') : undefined
            if (owner && out.has(owner)) out.add(it)
            for (const o of tiedTo(it)) {
                if (!o) continue
                if (out.has(it)) out.add(o)
                else if (out.has(o)) out.add(it)
            }
        }
    }
    let n = 0
    for (const it of out) {
        it.skipped = true
        if (it.step.kind !== 'already') n++
    }
    for (const it of out) if (it.step.kind !== 'already') it.step = { kind: 'left', reason: 'edited' }
    // a synced base that now stays under its new name keeps its old one from coming back beside it
    keepSyncedBases(vault, items)
    return n
}

const isAction = (it: Item): boolean =>
    it.step.kind === 'write' || it.step.kind === 'trash' || it.step.kind === 'move' || it.step.kind === 'receives'

/** The plan entry of an action: what the file goes from and to. Stores both byte strings as blobs
 *  so a redo and the pin can name them. */
async function entryOf(vault: string, it: Item): Promise<RunFile> {
    const store = (b: Cur) => (b === null ? Promise.resolve(null) : writeBlob(vault, it.file.area, b))
    const s = it.step
    let before: string | null
    let after: string | null
    if (s.kind === 'write') {
        before = await store(it.cur)
        after = await store(s.target)
    } else if (s.kind === 'trash' || s.kind === 'move') {
        before = await store(it.cur)
        after = null
    } else if (s.kind === 'receives') {
        before = null
        after = await store(s.from.cur)
    } else throw new Error('not an action')
    return { area: it.file.area, path: it.file.path, edits: [{ before, after }] }
}

// -- applying ---------------------------------------------------------------------------------

const TMP_PREFIX = '.bismuth-undo-'
const tmpName = (run: string, it: Item): string => `${TMP_PREFIX}${run}-${it.n}.tmp`

/** What a put back or redo needs to know while it writes. */
type Job = { vault: string; run: string; since: number; way: Way; try: string }

type Way = 'undo' | 'redo'

const inRecords = <T>(vault: string, name: string, work: (at: string) => T): T =>
    inRuns(join(vault, '.daemon'), name, work, real => mayPutBack(vault, real))

/** Notes that these files are done, one line for a file and the other end of its move, so that a try cut short tells
 *  the next one. A note that cannot be written is only missing: that file is then told by its bytes. */
function noteDone({ vault, run, way, try: of }: Job, its: Item[]): void {
    try {
        inRecords(vault, `${run}.done`, at => appendHere(at, `\n${JSON.stringify([way, of, ...its.map(it => keyOf(it.file))])}`))
    } catch (e) {
        console.error(`[undo] ${its[0]!.rel} is not noted as done`, e)
    }
}

/** The files that a try cut short had done: `of` is the time its put back is recorded with. Half a line, of one killed while it wrote, says nothing. */
function doneBefore(vault: string, run: string, way: Way, of: string): Set<string> {
    const out = new Set<string>()
    let text = ''
    try {
        text = inRecords(vault, `${run}.done`, at => new TextDecoder().decode(bytesAt(at) ?? new Uint8Array()))
    } catch (e) {
        console.error('[undo] what was done before cannot be read', e)
    }
    for (const line of text.split('\n'))
        try {
            const [as, at, ...keys] = JSON.parse(line) as unknown[]
            if (as === way && at === of) for (const key of keys) if (typeof key === 'string') out.add(key)
        } catch {
            /* says nothing */
        }
    return out
}

const forgetDone = (vault: string, run: string): void => inRecords(vault, `${run}.done`, at => rmSync(at, { force: true, recursive: true }))

/** A vault file's last look and its replacement happen under the note's hold, so an app save or a
 *  CLI write between them cannot be replaced unseen. A hold that cannot be had throws, and the
 *  file is left as unreadable. */
function underHold(job: Job, it: Item, step: () => Promise<'ok' | LeftReason>): Promise<'ok' | LeftReason> {
    if (it.file.area !== 'vault') return step()
    return holdNote(job.vault, it.rel, step)
}

/** Write `data` to the file at `segs`, only when it still holds `expected` right before the
 *  rename. A file that was absent is created with `link`, which never replaces one. */
const writeGuarded = (job: Job, it: Item, expected: Cur, data: Bytes): Promise<'ok' | LeftReason> =>
    underHold(job, it, () => writeGuardedNow(job, it, expected, data))

async function writeGuardedNow(job: Job, it: Item, expected: Cur, data: Bytes): Promise<'ok' | LeftReason> {
    const segs = it.segs!
    const abs = join(it.root, ...segs)
    const dir = dirname(abs)
    let done = false
    try {
        // the folders may be gone (a deleted file's folder); nothing in the path is a symlink
        const found = bytesOf(await inspect(it.root, segs))
        if (!same(found, expected)) return 'conflict'
        makeHeld(join(realpathSync.native(it.root), ...segs.slice(0, -1)), () => new Unreadable())
        const r = atOwnPlace(it, at => replaceExpected(at, join(dirname(at), tmpName(job.run, it)), expected, data))
        done = r === 'ok'
        return r
    } catch {
        return 'unreadable'
    } finally {
        if (!done && expected === null) await pruneEmptyDirs(it.root, dir, job.since)
    }
}

/** Has `work` change `it`, standing in its folder for an agent. Throws when a folder on the way is a link by now: what
 *  it leads to may be in the vault, and is still another file. */
function atOwnPlace<T>(it: Item, work: (at: string) => T): T {
    const segs = it.segs!
    const folder = join(realpathSync.native(it.root), ...segs.slice(0, -1))
    // by the name the disk has: Windows gives a file that is replaced the spelling it is called by
    const name = it.disk.slice(it.disk.lastIndexOf('/') + 1)
    return atChecked(join(it.root, ...segs.slice(0, -1), name), { replaces: true }, (at, stands) => {
        const here = realpathSync.native(stands ? '.' : dirname(at))
        if (!isSamePlace(here, folder)) throw new Unreadable()
        return work(at)
    })
}

/** The bytes of the plain file `at`, null when nothing is there. Throws for anything else. */
function bytesAt(at: string): Cur {
    let fd: number
    try {
        fd = openAt(at, true, constants.O_RDONLY)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
    }
    try {
        return new Uint8Array(readFileSync(fd))
    } finally {
        closeSync(fd)
    }
}

/** Puts `data` at `at` by way of `tmp`, when `at` still holds `expected`. Nothing in this process runs in between. */
function replaceExpected(at: string, tmp: string, expected: Cur, data: Bytes): 'ok' | LeftReason {
    try {
        const mode = expected === null ? undefined : lstatSync(at).mode & 0o777
        const fd = openSync(tmp, 'wx', mode ?? 0o644)
        try {
            writeFileSync(fd, data)
            // the umask narrows the mode of a new file
            if (mode !== undefined && process.platform !== 'win32') fchmodSync(fd, mode)
        } finally {
            closeSync(fd)
        }
        // the last look, as close to the rename as it gets
        if (!same(bytesAt(at), expected)) return 'conflict'
        if (expected !== null) {
            renameWithRetrySync(tmp, at)
            return 'ok'
        }
        try {
            linkSync(tmp, at)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'conflict'
            renameWithRetrySync(tmp, at) // a filesystem without hard links
        }
        return 'ok'
    } finally {
        rmSync(tmp, { force: true }) // gone already when it was renamed
    }
}

/** The trash copy of `it` that carries its Google sync state, when an earlier put back or redo
 *  deleted it: same name, same bytes. Null when there is none, or when the state is at the path. */
async function syncedTrashCopy(vault: string, it: Item, want: Bytes): Promise<string | null> {
    if (it.file.area !== 'vault' || movedSyncPairs(vault, '.trash', '.trash').length === 0) return null
    if (movedSyncPairs(vault, it.rel, it.rel).length > 0) return null
    const names = await readdir(join(vault, '.trash')).catch(() => [] as string[])
    // a long name is shortened in the trash, by the bytes of the form the disk had it in
    const last = lastOf(it)
    const wanted = [last, ...[last, last.normalize('NFC'), last.normalize('NFD')].map(trashName)].map(foldName)
    for (const name of names.sort().reverse()) {
        if (!/^\d+-/.test(name) || !wanted.includes(foldName(name.slice(name.indexOf('-') + 1)))) continue
        const rel = `.trash/${name}`
        if (movedSyncPairs(vault, rel, it.rel).length === 0) continue
        if (same(bytesOf(await inspect(vault, ['.trash', name]).catch(() => null)), want)) return rel
    }
    return null
}

/** An approval the person gave on an inbox page and the daemon has not picked up yet. */
const pendingApproval = (vault: string, rel: string): Promise<boolean> =>
    DAEMON_PAGE_RE.test(rel)
        ? present(vault, `.daemon/pages/.triggers/${rel.slice(rel.lastIndexOf('/') + 1, -3)}`)
        : Promise.resolve(false)

/** Why a file cannot be trashed: something of the person's hangs on it and would go along, or it is
 *  not the file that was planned. Null when it can. */
async function keptFromTrash({ vault }: Job, it: Item): Promise<LeftReason | null> {
    for (const p of sidecarPairs(it.rel, '.trash/0')) if (await present(vault, p.from)) return 'edited'
    if (await pendingApproval(vault, it.rel)) return 'edited'
    return same(bytesOf(await inspect(it.root, it.segs!)), it.cur) ? null : 'conflict'
}

const trashItem = (job: Job, it: Item): Promise<'ok' | LeftReason> => underHold(job, it, () => trashItemNow(job, it))

async function trashItemNow(job: Job, it: Item): Promise<'ok' | LeftReason> {
    const kept = await keptFromTrash(job, it)
    if (kept) return kept
    // a vault file is held already (underHold); anything else has no hold to wait for
    if (it.file.area === 'vault') await deleteHeldEntrySynced(job.vault, it.disk)
    else await deleteEntrySynced(job.vault, it.disk)
    await pruneEmptyDirs(it.root, dirname(join(it.root, ...it.segs!)), job.since)
    return 'ok'
}

/** Move a file, its sidecars first: killed between the two, the next try finds them in place and
 *  only the file left to move. `moveEntry` then finds none to carry, so it can never replace one. */
async function moveItem(job: Job, it: Item, to: Item): Promise<'ok' | LeftReason> {
    const { vault } = job
    if (!to.segs) return 'unreadable'
    const pairs = []
    for (const p of sidecarPairs(it.rel, to.rel)) {
        if (!(await present(vault, p.from))) continue
        if (await present(vault, p.to)) return 'exists'
        pairs.push(p)
    }
    if (!DAEMON_PAGE_RE.test(to.rel) && (await pendingApproval(vault, it.rel))) return 'edited'
    const here = await inspect(it.root, it.segs!)
    if (!same(bytesOf(here), it.cur)) return 'conflict'
    const there = await inspect(to.root, to.segs)
    if (there !== null && there.id !== here?.id) return 'exists'
    checkOutsideWrite(pairs.flatMap(p => [join(vault, p.from), join(vault, p.to)]), { replaces: true, ahead: true, moves: true })
    const moved: typeof pairs = []
    try {
        for (const p of pairs) {
            makeFolderFor(join(vault, p.to), { replaces: true })
            renameInVault(vault, p.from, p.to)
            moved.push(p)
        }
        await moveEntrySynced(vault, it.disk, to.rel)
        for (const p of moved) noteTrashed(vault, p.to, p.from)
    } catch (e) {
        for (const p of moved.reverse())
            if (!(await present(vault, p.from)))
                try {
                    renameInVault(vault, p.to, p.from)
                } catch (err) {
                    console.error(`[undo] ${p.from} stays at ${p.to}`, err)
                }
        throw e
    }
    it.carried = pairs.filter(p => !p.from.startsWith('.daemon/pages/.')).flatMap(p => [p.from, p.to])
    await pruneEmptyDirs(it.root, dirname(join(it.root, ...it.segs!)), job.since)
    return 'ok'
}

/** Run one item's step. Returns ok, or the reason the file was left. */
async function applyItem(job: Job, it: Item): Promise<'ok' | LeftReason> {
    const s = it.step
    if (!it.segs) return 'unreadable'
    try {
        if (s.kind === 'write') {
            const copy = it.cur === null ? await syncedTrashCopy(job.vault, it, s.target) : null
            if (copy === null) return await writeGuarded(job, it, it.cur, s.target)
            if ((await inspect(it.root, it.segs)) !== null) return 'conflict'
            await moveEntrySynced(job.vault, copy, it.rel)
            return 'ok'
        }
        if (s.kind === 'trash') return await trashItem(job, it)
        if (s.kind === 'move') return await moveItem(job, it, s.to)
    } catch (e) {
        const taken = e instanceof AppError && e.code === 'EEXIST' && !(e instanceof FileInTheWay)
        return s.kind !== 'trash' && taken ? 'exists' : 'unreadable'
    }
    return 'unreadable'
}

/** Take back what was just written at a path where nothing was, if it is still that. */
async function unwrite(job: Job, it: Item, target: Bytes): Promise<void> {
    try {
        atOwnPlace(it, at => {
            if (same(bytesAt(at), target)) unlinkSync(at)
        })
    } catch {
        return
    }
    await pruneEmptyDirs(it.root, dirname(join(it.root, ...it.segs!)), job.since)
}

/** How many times a path reads as a sidecar of another (`x.pdf.md.draw` is one of `x.pdf.md`). */
function sidecarDepth(rel: string): number {
    const owner = ownerOf(rel)
    return owner ? 1 + sidecarDepth(owner) : 0
}

/** The paths the steps can write, for the note that these are not another run's changes. */
function writesOf(job: Job, items: Item[]): string[] {
    const out = new Set<string>(['.trash'])
    for (const it of items) {
        if (!isAction(it)) continue
        out.add(it.rel)
        if (it.step.kind === 'write') out.add(join(dirname(it.rel), tmpName(job.run, it)))
        if (it.step.kind === 'move')
            for (const p of sidecarPairs(it.rel, it.step.to.rel)) out.add(p.from).add(p.to)
    }
    return [...out]
}

/** The write at the old path of a file that was moved and changed: done with its mate's delete. */
const isTiedWrite = (it: Item): boolean => it.step.kind === 'write' && it.mate?.step.kind === 'trash'

/** Apply every action step, sidecars before the files they belong to. A step that finds its file
 *  changed is left and reported. `asUser` notes the writes as the person's own, so another run that
 *  is recording does not take them for its changes. */
async function applyAll(job: Job, items: Item[], asUser: boolean): Promise<Map<Item, LeftReason>> {
    const failed = new Map<Item, LeftReason>()
    const steps = items
        .filter(it => isAction(it) && it.step.kind !== 'receives' && !isTiedWrite(it))
        .map(it => ({ it, depth: sidecarDepth(it.rel) }))
        .sort((a, b) => b.depth - a.depth)
    if (steps.length === 0) return failed
    const end = asUser ? beginUserWrite(job.vault, writesOf(job, items)) : undefined
    let n = 0
    // What was written and not what is there: a script that goes on may have written it again.
    const note = (it: Item, text: Bytes | null) => {
        if (asUser) noteDefinition(job.vault, it.rel, text)
    }
    const wrote = async (...its: Item[]) => {
        for (const it of its) {
            it.done = true
            // it may be taken back, so it is noted with its mate
            if (isTiedWrite(it)) continue
            if (it.step.kind === 'write') note(it, it.step.target)
            else if (it.step.kind === 'receives') note(it, it.step.from.cur)
            else note(it, null)
        }
        n++
        if (undoHooks.afterFile) await undoHooks.afterFile(n)
    }
    try {
        for (const { it } of steps) {
            const back = it.mate && isTiedWrite(it.mate) ? it.mate : null
            let r: 'ok' | LeftReason = 'ok'
            if (back) {
                // Written first and then trashed: killed between the two, the next try sees the old
                // path is right and only has the delete left.
                r = (await keptFromTrash(job, it).catch(() => 'unreadable' as const)) ?? (await applyItem(job, back))
                if (r === 'ok') await wrote(back)
            }
            if (r === 'ok') {
                r = await applyItem(job, it)
                if (r !== 'ok' && back?.step.kind === 'write') {
                    await unwrite(job, back, back.step.target)
                    back.done = false
                }
            }
            if (r === 'ok' && back?.step.kind === 'write') note(back, back.step.target)
            if (r === 'ok') {
                const ends = [it, ...(it.step.kind === 'move' ? [it.step.to] : [])]
                noteDone(job, back ? [...ends, back] : ends)
                await wrote(...ends)
            } else {
                failed.set(it, r)
                if (it.step.kind === 'move') failed.set(it.step.to, r)
                if (back) failed.set(back, r)
            }
        }
    } finally {
        end?.()
        const movedTo = (it: Item) => (it.step.kind === 'move' ? it.step.to : it.was)
        await followMoved(job.vault, steps.flatMap(({ it }) => (it.done && movedTo(it) ? [{ from: it.rel, to: movedTo(it)!.rel }] : [])), asUser)
    }
    return failed
}

/** What each file was moved to, or `it` itself, with its text before and after; undefined for one that did not change now. A
 *  file that a try cut short had done has its text of before in the record: `first` reads it, and gives null for a file
 *  that was as it should be before that try, whose blocks are not to follow again. */
async function putBack(it: Item, first: (it: Item) => Promise<Cur>): Promise<{ to: Item; before: Bytes; after: Bytes } | undefined> {
    const isSet = (x: Item | undefined): x is Item => !!x && (x.done === true || x.step.kind === 'already')
    const s = it.step
    if (!isSet(it)) return undefined
    const before = s.kind === 'already' ? await first(it).catch(() => null) : it.cur
    if (before === null) return undefined
    // the mate of a file that is trashed may be another file; of two that are done, the one the run added is the one that moved
    const ends = s.kind === 'trash' ? [it.began] : s.kind === 'already' && it.file.edits[0]?.before === null ? [it.began, it.mate] : []
    const moved = s.kind === 'move' ? s.to : ends.find(isSet)
    const to = moved ?? (s.kind === 'trash' ? undefined : it)
    const after = s.kind === 'move' ? it.cur : to?.step.kind === 'write' ? to.step.target : (to?.cur ?? null)
    return to && after !== null ? { to, before, after } : undefined
}

/** The plan of the calendar is no part of the record, so its blocks go by what the files are now. It comes after the last
 *  file, so a put back cut short leaves it to the next try, which goes through all of them again. */
async function followPlans(vault: string, items: Item[], first: (it: Item) => Promise<Cur>): Promise<void> {
    try {
        const files: MovedFile[] = []
        const back: MovedBack = []
        const changed = new Map<string, { before: string; after: string }>()
        for (const it of items) {
            const r = await putBack(it, first)
            if (!r) continue
            if (r.to !== it) back.push({ from: it.rel, to: r.to.rel })
            if (!/\.(md|base\.jsonl)$/i.test(it.rel)) continue
            files.push({ was: it.rel, now: r.to.rel, today: r.to.rel })
            changed.set(r.to.rel, { before: Buffer.from(r.before).toString('utf8'), after: Buffer.from(r.after).toString('utf8') })
        }
        if (files.length) await plansFollow(await getFileAccess(), vault, files, changed, back)
    } catch (e) {
        console.error('[undo] the plan of the calendar did not follow', e)
    }
}

/** The run's record puts back the links in the notes it could read. Those in notes hidden from it, which the app
 *  had follow the run's move, follow the way back too: here for the person, else by the app. */
async function followMoved(vault: string, moves: { from: string; to: string }[], asUser: boolean): Promise<void> {
    try {
        owe(vault, moves.map(m => ({ ...m, channel: 'daemon' as const })))
        if (moves.length && asUser)
            await finishOwed(vault, async (paths, write) => {
                const end = beginUserWrite(vault, paths)
                try {
                    return await write()
                } finally {
                    end?.()
                }
            }, true)
    } catch (e) {
        console.error('[undo] the links in hidden notes did not follow', e)
    }
}

/** Remove the temp files a killed put back of this run left beside the files it was writing. */
async function dropLeftovers(vault: string, r: RunRecord): Promise<void> {
    const dirs = new Set<string>()
    for (const f of [...r.files, ...(r.undone?.files ?? [])]) {
        const segs = segmentsOf(f.path)
        if (segs) dirs.add(join(areaRoot(vault, f.area), ...segs.slice(0, -1)))
    }
    await mapWithConcurrency([...dirs], poolSize(), async dir => {
        const names = await readdir(dir).catch(() => [] as string[])
        for (const name of names)
            if (name.startsWith(`${TMP_PREFIX}${r.id}-`) && name.endsWith('.tmp'))
                try {
                    removeChecked(join(dir, name))
                } catch {
                    // gone, or its folder leads elsewhere
                }
    })
}

function resultOf(items: Item[], failed: Map<Item, LeftReason>, withheld: number): UndoResult {
    const res: UndoResult = { changed: [], already: [], left: [], ...(withheld > 0 && { withheld }) }
    for (const it of items.filter(it => !it.skipped)) {
        const f = failed.get(it)
        if (f) res.left.push({ path: it.rel, reason: f })
        else if (it.step.kind === 'left') res.left.push({ path: it.rel, reason: it.step.reason })
        else if (it.step.kind === 'already') res.already.push(it.rel)
        else if (it.done) res.changed.push(it.rel)
        for (const p of it.carried ?? []) if (!res.changed.includes(p)) res.changed.push(p)
    }
    return res
}

// -- locking ----------------------------------------------------------------------------------

const held = new Set<string>()
const queues = new Map<string, Promise<void>>()

/** A lock nobody has renewed for this long is dead, whatever its pid says: pids are reused. */
const LOCK_STALE_MS = 10 * 60_000
const LOCK_RENEW_MS = 60_000

/** Whether the records in the folder whose real place is `real` may be changed. A script can lead `.daemon`, or the folder,
 *  to a hidden one or to the notes at any moment. */
const mayPutBack = (vault: string, real: string): boolean => mayCommandWriteIn(vault, real)

function assertMayPutBack(vault: string): void {
    const dir = runsDir(join(vault, '.daemon'))
    if (!existsSync(dir) || mayPutBack(vault, leadsTo(dir))) return
    // the link may be the person's own, and is not to be removed for a vault whose rules cannot be read now
    if (daemonPlaceKind(vault, leadsTo(dir)) === 'unknown') throw unknownFolder('.daemon/logs/runs')
    throw new AppError('EINVAL', 'the records of the runs are behind a link to a hidden folder, or to another folder of the vault; remove the link first', 409)
}

type Lock = { daemonDir: string; name: string; token: string }

function readLock(file: string): { token: string; at: number } | null {
    try {
        const st = lstatSync(file)
        return st.isFile() ? { token: readFileSync(file, 'utf8'), at: st.mtimeMs } : null
    } catch {
        return null
    }
}

/** Whether the process that took a lock is gone. Its own pid counts: this process holds no such
 *  lock (`held` was asked first), so an earlier process had the same pid. */
function lockIsDead(l: { token: string; at: number }): boolean {
    if (Date.now() - l.at > LOCK_STALE_MS) return true
    const pid = parseInt(l.token, 10)
    return Number.isInteger(pid) && pid > 0 && (pid === process.pid || !pidAlive(pid))
}

/** Whether `change` was made: false when it fails. */
function tried(change: () => void): boolean {
    try {
        change()
        return true
    } catch {
        return false
    }
}

/** A lock file beside the run's record, so a second process (the CLI, headless) is turned away too.
 *  It appears with its pid already in it (a link of a written file), so nobody reads it half made.
 *  A dead lock is taken over. */
async function takeFileLock(vault: string, id: string): Promise<Lock> {
    const daemonDir = join(vault, '.daemon')
    const tag = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`
    const token = `${process.pid} ${tag}`
    const isTaken = inRuns(daemonDir, `${id}.lock`, file => {
        const mine = join(dirname(file), `.${id}.${tag}.lock.tmp`)
        const aside = join(dirname(file), `.${id}.${tag}.dead.tmp`)
        try {
            writeFileSync(mine, token, { flag: 'wx' })
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    linkSync(mine, file)
                    return true
                } catch (e) {
                    // a filesystem without hard links
                    if ((e as NodeJS.ErrnoException).code !== 'EEXIST' && tried(() => writeFileSync(file, token, { flag: 'wx' }))) return true
                }
                const seen = readLock(file)
                if (!seen) continue // released meanwhile
                if (!lockIsDead(seen)) return false
                // Moved aside, then looked at: someone else may have taken the dead lock over already,
                // and theirs goes back.
                tried(() => renameSync(file, aside))
                const got = readLock(aside)
                if (got && got.token !== seen.token) {
                    tried(() => linkSync(aside, file))
                    return false
                }
            }
            return false
        } finally {
            rmSync(mine, { force: true })
            rmSync(aside, { force: true })
        }
    }, real => mayPutBack(vault, real))
    if (!isTaken) throw conflict('this run is being put back already')
    return { daemonDir, name: `${id}.lock`, token }
}

/** Changes a lock while it is still ours. */
function onLock({ daemonDir, name, token }: Lock, change: (file: string) => void): void {
    inRuns(daemonDir, name, file => {
        if (readLock(file)?.token === token) change(file)
    }, real => mayPutBack(dirname(daemonDir), real))
}

async function withRunLock<T>(vault: string, id: string, fn: () => Promise<T>): Promise<T> {
    let real = vault
    try {
        real = realpathSync(vault)
    } catch {
        /* no such vault: the record is not found either */
    }
    const key = `${real}\0${id}`
    if (held.has(key)) throw conflict('this run is being put back already')
    held.add(key)
    let lock: Lock | null = null
    let renew: ReturnType<typeof setInterval> | undefined
    let release: () => void = () => {}
    let tail: Promise<void> | null = null
    try {
        assertMayPutBack(vault)
        await loadRun(vault, id) // an id that names no run never becomes a lock's path
        lock = await takeFileLock(vault, id)
        const taken = lock
        renew = setInterval(() => void tried(() => onLock(taken, file => utimesSync(file, new Date(), new Date()))), LOCK_RENEW_MS)
        renew.unref?.()
        // different runs of one vault take turns: they may touch the same file
        const prev = queues.get(real) ?? Promise.resolve()
        const mine = new Promise<void>(r => (release = r))
        tail = prev.then(() => mine)
        queues.set(real, tail)
        await prev
        return await fn()
    } finally {
        clearInterval(renew)
        release()
        if (tail && queues.get(real) === tail) queues.delete(real)
        if (lock) tried(() => onLock(lock!, file => rmSync(file, { force: true })))
        held.delete(key)
    }
}

// -- the two entry points ---------------------------------------------------------------------

const notFound = (id: string) => new AppError('ENOENT', `no such run: ${id}`, 404)

async function loadRun(vault: string, id: string): Promise<RunRecord> {
    const r = await readRun(join(vault, '.daemon'), id)
    if (!r) throw notFound(id)
    return r
}

/** Whether a put back leaves the file at a vault-relative path as it is. */
export type Skip = (path: string) => boolean

/** Makes each file of `done` need nothing, with the other end of its move. */
function keepDone(items: Item[], done: Set<string>): void {
    for (const it of items.filter(x => done.has(keyOf(x.file)))) {
        const other = it.step.kind === 'move' ? it.step.to : it.step.kind === 'receives' ? it.step.from : it.mate
        for (const x of [it, other]) if (x) x.step = { kind: 'already' }
    }
}

/** The same for what a try cut short had noted as done. A move is noted with both its ends. */
function keepNoted(items: Item[], noted: Set<string>): void {
    for (const it of items.filter(x => noted.has(keyOf(x.file)))) {
        const other = it.step.kind === 'move' ? it.step.to : it.step.kind === 'receives' ? it.step.from : it
        for (const x of [it, other]) x.step = { kind: 'already' }
    }
}

export type UndoOptions = {
    /** The person asked for it (default): other runs that are recording do not count the writes as
     *  their own. False for an agent's call, which is a change of the run the agent is in. */
    asUser?: boolean
    /** Throws to refuse, or returns which files to leave. Called with the record the files are then
     *  written from, under the run's lock and before anything is written: the record is a file, so
     *  one read earlier can differ. */
    check?: (r: RunRecord) => Skip | void | Promise<Skip | void>
}

const jobOf = (vault: string, r: RunRecord, way: Way): Job => ({ vault, run: r.id, since: Date.parse(r.startedAt) || 0, way, try: r.undone?.at ?? '' })

/** Put back what a run changed. 404 for an unknown run; 409 when it is already put back, is still
 *  recording, or a put back of it is running. A put back cut short is finished by running it again,
 *  and a run whose redo or whose `skip` left some files can be put back again. */
export async function undoRun(vault: string, id: string, opts: UndoOptions = {}): Promise<UndoResult> {
    return withRunLock(vault, id, async () => {
        const daemonDir = join(vault, '.daemon')
        const r = await loadRun(vault, id)
        const skip = await opts.check?.(r)
        const partial = r.undone?.partial === true
        const resuming = r.undone?.applying === true || partial
        if (r.undone && !resuming) throw conflict('this run is already put back')
        if (r.endedAt === undefined && recordingActive(vault, id)) throw conflict('this run is still going')
        await dropLeftovers(vault, r)

        const blob = blobReader((f, sha) => readFileBlob(vault, f.area, f.path, sha))
        const items = await planFiles(vault, r.files, blob)
        // One that is back stays as it is, whatever the person did with it since: only the files that were left are
        // done now
        const back = new Set(r.undone?.back)
        keepDone(items, back)
        // the notes are of the try that was cut short, or of an older one, which say nothing now
        if (r.undone?.applying) keepNoted(items, doneBefore(vault, id, 'undo', r.undone.at))
        else tried(() => forgetDone(vault, id))
        const withheld = skip ? leaveOut(vault, items, skip) : 0
        const entries = new Map<Item, RunFile>()
        const unkept = new Set<Item>()
        await mapWithConcurrency(items.filter(isAction), poolSize(), async it => {
            try {
                entries.set(it, await entryOf(vault, it))
            } catch {
                unkept.add(it)
            }
        })
        // a file whose bytes could not be kept is not touched, nor is the other end of its move
        for (const it of unkept) {
            const tied = isTiedWrite(it) || (it.mate && isTiedWrite(it.mate)) ? it.mate! : it
            const other = it.step.kind === 'move' ? it.step.to : it.step.kind === 'receives' ? it.step.from : tied
            for (const x of [it, other]) {
                x.step = { kind: 'left', reason: 'unreadable' }
                entries.delete(x)
            }
        }
        // What a cut-short put back planned, or what a redo had to leave. A file that needs nothing
        // now was done then; one that is left now may have been done and edited since. Both stay in
        // the record for redo.
        const old = new Map((r.undone?.files ?? []).map(f => [keyOf(f), f]))
        const planned = (pick: (it: Item) => RunFile | undefined): RunFile[] =>
            items.map(it => pick(it) ?? old.get(keyOf(it.file))).filter(f => f !== undefined)
        // done by an earlier put back, before the one that was cut short or this one
        const earlier = new Set(r.undone?.applying ? r.undone.earlier : old.keys())
        const at = partial && !r.undone?.applying ? undefined : r.undone?.at
        const save = async (files: RunFile[], more: Omit<NonNullable<RunRecord['undone']>, 'at' | 'files'>) => {
            if (files.length === 0) delete r.undone
            else r.undone = { at: at ?? new Date().toISOString(), files, ...more }
            await pinRun(vault, r) // before the record names a blob, the blob is pinned
            await writeRun(daemonDir, r, real => mayPutBack(vault, real))
        }
        /** The record once nothing is left to write: it names only what was done. */
        const settle = async (failed: Map<Item, LeftReason>): Promise<UndoResult> => {
            const res = resultOf(items, failed, withheld)
            // put back again after a partial redo, and every file that redo brought back had to stay:
            // the run is as partly put back as it was
            const still =
                partial &&
                !items.some(it => it.done) &&
                items.some(it => (failed.has(it) || it.step.kind === 'left') && !old.has(keyOf(it.file)))
            await save(planned(it => (it.done ? entries.get(it) : undefined)), {
                // what `skip` left is still to be put back
                ...((still || withheld > 0) && { partial: true }),
                ...(withheld > 0 && { back: Array.from(new Set([...back, ...items.filter(it => it.done || (it.step.kind === 'already' && old.has(keyOf(it.file)))).map(it => keyOf(it.file))])) }),
                ...(res.left.length > 0 && { left: res.left }),
            })
            tried(() => forgetDone(vault, id))
            return res
        }

        // what the first try found, with what the person wrote after the run
        const first = async (it: Item): Promise<Cur> => {
            const key = keyOf(it.file)
            if (!old.has(key) || earlier.has(key)) return null
            const sha = old.get(key)!.edits[0]?.before
            return sha ? readBlob(vault, it.file.area, sha) : blob(it.file, it.file.edits.at(-1)?.after ?? null)
        }
        if (entries.size === 0 && resuming) await followPlans(vault, items, first)
        if (entries.size === 0) return resuming ? settle(new Map()) : resultOf(items, new Map(), withheld)
        // 1. the plan: pinned and recorded before the first file is written
        for (const it of entries.keys()) earlier.delete(keyOf(it.file))
        await save(planned(it => entries.get(it)), { applying: true, ...(withheld > 0 && { partial: true }), ...(back.size > 0 && { back: [...back] }), ...(earlier.size > 0 && { earlier: [...earlier] }) })
        // 2. the files, 3. the record
        const failed = await applyAll(jobOf(vault, r, 'undo'), items, opts.asUser !== false)
        await followPlans(vault, items, first)
        return settle(failed)
    })
}

/** Bring back what a put back undid, keeping what was edited since. Files it has to leave stay in
 *  the record, so it can be run again once they are resolved. 404 for an unknown run; 409 when there
 *  is nothing to redo. */
export async function redoRun(vault: string, id: string, opts: UndoOptions = {}): Promise<UndoResult> {
    return withRunLock(vault, id, async () => {
        const r = await loadRun(vault, id)
        const skip = await opts.check?.(r)
        if (!r.undone) throw conflict('nothing to redo: this run is not put back')
        await dropLeftovers(vault, r)
        const blob = blobReader((f, sha) => readBlob(vault, f.area, sha))
        const items = await planFiles(vault, r.undone.files, blob)
        if (r.undone.redoing) keepNoted(items, doneBefore(vault, id, 'redo', r.undone.at))
        else tried(() => forgetDone(vault, id))
        const withheld = skip ? leaveOut(vault, items, skip) : 0
        const daemonDir = join(vault, '.daemon')
        // what a try cut short had done, and what this one does: a file that was as it should be before them is not in it
        const before = new Set(r.undone.redoing)
        const redoing = new Set([...before, ...items.filter(isAction).map(it => keyOf(it.file))])
        if (redoing.size > before.size) {
            r.undone.redoing = [...redoing]
            // what this brings back is no longer done, also when it is cut short
            if (r.undone.back) r.undone.back = r.undone.back.filter(key => !redoing.has(key))
            await writeRun(daemonDir, r, real => mayPutBack(vault, real))
        }
        const failed = await applyAll(jobOf(vault, r, 'redo'), items, opts.asUser !== false)
        await followPlans(vault, items, async it => (before.has(keyOf(it.file)) ? blob(it.file, it.file.edits.at(-1)?.after ?? null) : null))
        const left = items.filter(it => failed.has(it) || it.step.kind === 'left').map(it => it.file)
        const res = resultOf(items, failed, withheld)
        // some files are as the run left them again: the run can be put back once more
        const partial = r.undone.partial === true || left.length < items.length
        const stay = new Set(left.map(keyOf))
        const back = (r.undone.back ?? []).filter(key => stay.has(key))
        if (left.length === 0) delete r.undone
        else r.undone = { at: r.undone.at, files: left, ...(partial && { partial }), ...(back.length > 0 && { back }), ...(res.left.length > 0 && { left: res.left }) }
        await writeRun(daemonDir, r, real => mayPutBack(vault, real))
        tried(() => forgetDone(vault, id))
        return res
    })
}
