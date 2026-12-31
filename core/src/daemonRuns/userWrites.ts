// core/src/daemonRuns/userWrites.ts
// Which files the person saved from the app while a daemon run was recording. The core server and
// the daemon are separate processes, so the notes travel through small files under
// `<vault>/.daemon/state/` (git-ignored there): a `recording/` folder with one marker per run being
// recorded, and one file of notes for each process that writes, `user-writes-<pid>-<random>.jsonl`. With no run
// recording the server pays one existence check and writes nothing.
//
// Each process appends to a file that it made itself. A file two of them share can be replaced by one (openAt gives a
// file it is not sure of a copy) while the other adds a line to it, and that line is gone: an undo would then take the
// person's save for the run's.
//
// Each line also goes to `user-writes.jsonl`, the one file a daemon of an earlier version reads: app and daemon are updated
// one after the other. A reader of this version finds what that file lost in the file of the process.
//
// Each line goes to this computer's own folder too, `~/.bismuth/user-writes/<vault>/`, made while a run is recorded. The
// two are read apart, so that a line in the vault that says something else of a save changes nothing of what is there.
// It holds a marker for each run as well, and a save is noted while either marker is there.
//
// A note covers a time RANGE, from just before the write starts to just after it ends, because a
// snapshot can land anywhere inside a save; the recorder asks which paths were being written in the
// window between two snapshots. A path covers everything under it, and '' (the vault root) covers
// everything: a mutation whose paths are unknown is noted that way, never skipped.
//
// The same files carry the windows in which a run's own file tools (Write, Edit) were open, marked
// with the run's id: another run recording at the same time reads them like a person's write, so a
// call that names its files beats another run's shell call for those files.
//
// A file can be spelled several ways (letter case, composed or decomposed accents, through a
// symlink), and git reports only one of them. Notes therefore hold every spelling of a path, and
// covering is compared without case: covering too much only means a change is not put back.
//
// A script that a run starts can leave a link in place of these folders and files. Nothing is written or deleted in a
// folder that leads out of the vault (daemonFolders.ts), nor through a link in place of the notes.

import {
    accessSync,
    appendFileSync,
    constants,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    readlinkSync,
    realpathSync,
    rmSync,
    rmdirSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { pidAlive } from '../daemonState'
import { tmpKey } from '../atomicWrite'
import { bismuthHome, vaultCacheKey } from '../bismuthHome'
import { asWriter, commandWriter, type CommandWriter } from '../commandWriter'
import { appendHere, inDaemonFolder, isDaemonFolder } from '../daemonFolders'

/** A marker that names no process stops counting as recording after this long. */
const STALE_MS = 12 * 3_600_000
/** One whose process is alive counts for this long: a run can sit open through a long sleep of the
 *  machine, while a process id can come back as some other process. */
const STALE_LIVE_MS = 7 * 86_400_000
/** A file's ink and its companion note. fileKinds.ts owns these names; it is not imported, because it
 *  brings the whole base parser into the daemon (a test holds the two together). */
export const sidecarsOf = (path: string): string[] => [`${path}.draw`, `${path}.md`]
/** How often a write that is still going checks whether a run has started recording. */
const WATCH_MS = 250

const RECORDING = 'recording'
/** The notes of this process. Random, so a process that gets the id of an earlier one, or a worker of this one, makes
 *  another. */
const WRITES = `user-writes-${process.pid}-${randomBytes(6).toString('hex')}.jsonl`
/** The file all processes share, for a daemon or an app of an earlier version. */
const SHARED_WRITES = 'user-writes.jsonl'
/** The notes of any process, and the file they share. */
const isNotes = (name: string) => /^user-writes(-\d+-[0-9a-f]{12})?\.jsonl$/.test(name)
const stateDir = (vault: string) => join(vault, '.daemon', 'state')
/** Removes every process's notes, standing in the state folder. */
function dropNotes(): void {
    for (const name of readdirSync('.').filter(isNotes)) {
        try {
            // a folder in its place, left here, would make every later change the person's
            rmSync(name, { force: true, recursive: true })
        } catch {
            /* the others still go */
        }
    }
}

const recDir = (vault: string) => join(stateDir(vault), RECORDING)
/** The markers on this computer, beside the notes at {@link keptDir}. */
const keptRecDir = (vault: string) => join(keptDir(vault), RECORDING)
const markersOf = (vault: string, id: string) => [recDir(vault), keptRecDir(vault)].map(dir => join(dir, id))

/** `a//b/`, `./a`, `x/../a` and `/a` all read as `a`; `''` and `.` are the vault root. Accents are
 *  composed, the form git reports. */
export function normalizeWritePath(p: string): string {
    const out: string[] = []
    for (const part of p.split(/[\\/]+/)) {
        if (part === '' || part === '.') continue
        if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
        else out.push(part)
    }
    return out.join('/').normalize('NFC')
}

/** A path without its letter case, for comparing names a disk may treat as one file. Upper case,
 *  because lower-casing a Greek sigma depends on its neighbours. */
export function foldPath(p: string): string {
    return normalizeWritePath(p).toUpperCase()
}

/** `abs` with every symlink resolved and the names as the disk spells them. What does not exist yet
 *  is kept as given, below its nearest folder that does. */
function realOf(abs: string): string {
    const tail: string[] = []
    let probe = abs
    let links = 0
    for (;;) {
        try {
            return join(realpathSync.native(probe), ...tail)
        } catch {
            try {
                // a link whose target is not there yet: a write creates the target
                const target = resolve(dirname(probe), readlinkSync(probe))
                if ((links += 1) > 40) return abs
                probe = target
                continue
            } catch {
                /* not a link */
            }
            const parent = dirname(probe)
            if (parent === probe) return abs
            tail.unshift(basename(probe))
            probe = parent
        }
    }
}

/**
 * Every vault-relative spelling (normalized) under which a write to the absolute path `abs` can show
 * up in the vault repo or the memory repo: as given, and with symlinks resolved. Empty when it lies
 * outside both.
 */
export function vaultSpellings(vault: string, abs: string): string[] {
    const memory = join('.daemon', 'memory')
    const roots: [root: string, prefix: string][] = [
        [resolve(vault), ''],
        [realOf(resolve(vault)), ''],
        // the memory folder can itself be a link to somewhere outside the vault
        [realOf(resolve(vault, memory)), memory],
    ]
    const out = new Set<string>()
    for (const path of new Set([resolve(abs), realOf(resolve(abs))]))
        for (const [root, prefix] of roots) {
            const rel = relative(root.normalize('NFC'), path.normalize('NFC'))
            if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue
            out.add(normalizeWritePath(join(prefix, rel)))
        }
    return [...out]
}

/** A temp file of `atomicWrite.ts`, which carries a key of the name it is about to become. */
const ATOMIC_TMP = /^(.*\/)?\.([0-9a-f]{16})\.\d+\.\d+\.tmp$/i

/** `path` as a temp file's name would say it: its folder and the key of its name. */
const tmpTarget = (path: string): string => {
    const at = path.lastIndexOf('/') + 1
    return foldPath(path.slice(0, at) + tmpKey(path.slice(at)))
}

/** A test for whether `written` (a set of paths and folders) covers a vault-relative path. */
function coverer(written: ReadonlySet<string>): (path: string) => boolean {
    if (written.size === 0) return () => false
    const folded = new Set([...written].map(foldPath))
    if (folded.has('')) return () => true
    const becoming = new Set([...folded].map(tmpTarget))
    const covers = (path: string): boolean => {
        let acc = ''
        for (const part of path.split('/')) {
            acc = acc === '' ? part : `${acc}/${part}`
            if (folded.has(acc)) return true
        }
        return false
    }
    return path => {
        const p = foldPath(path)
        const tmp = ATOMIC_TMP.exec(p)
        return covers(p) || (tmp !== null && becoming.has(foldPath((tmp[1] ?? '') + tmp[2])))
    }
}

/** Whether `written` covers the vault-relative `path`. */
export function writtenCovers(written: ReadonlySet<string>, path: string): boolean {
    return coverer(written)(path)
}

/** Where the notes of `vault` are on this computer, by the real place of the vault: the app and the daemon may name it by
 *  two paths. */
const keptDir = (vault: string) => bismuthHome('user-writes', vaultCacheKey(realOf(resolve(vault))))

/** Makes {@link keptDir} with the marker `id`, for this person alone. Where it cannot be made, what is in the vault is all
 *  there is. */
function makeKept(kept: string, id: string, marker: string): void {
    try {
        mkdirSync(join(kept, RECORDING), { recursive: true, mode: 0o700 })
        writeFileSync(join(kept, RECORDING, id), marker, { mode: 0o600 })
    } catch (e) {
        console.error(`[daemon-runs] ${kept}: ${e instanceof Error ? e.message : String(e)}`)
    }
}

/** Removes the notes at {@link keptDir}. */
function dropKept(kept: string): void {
    try {
        rmSync(kept, { force: true, recursive: true })
    } catch {
        /* what is left only has more changes taken for the person's */
    }
}

/** A run starts recording: from now the server notes the paths it saves. Throws where it cannot. */
export function recordingStarted(vault: string, id: string): void {
    const refuse = (dir: string) => new Error(`${dir} leads out of the vault`)
    if (!isDaemonFolder(vault, stateDir(vault))) throw refuse(stateDir(vault))
    const kept = keptDir(vault)
    const marker = `${Date.now()} ${process.pid}`
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            mkdirSync(stateDir(vault), { recursive: true })
            const made = inDaemonFolder(vault, stateDir(vault), () => {
                // Old notes go before the marker does: once it exists, a write may be noted at any moment.
                if (!hasMarkers(RECORDING)) {
                    dropNotes()
                    if (!holdsMarker(join(kept, RECORDING))) dropKept(kept)
                }
                makeKept(kept, id, marker)
                mkdirSync(RECORDING, { recursive: true })
                return inDaemonFolder(vault, RECORDING, () => {
                    rmSync(id, { force: true })
                    writeFileSync(id, marker, { flag: 'wx' })
                })
            })
            if (!made?.result) throw refuse(recDir(vault))
            break
        } catch (e) {
            // a run ending at the same moment can remove the folder between the two calls
            if (attempt === 1) throw e
        }
    }
    markers.set(runKey(vault, id), markerIds(vault, id))
    // the files are there and measured before the run does anything, so one that goes missing later shows
    append(vault, { started: id }, id)
    if (!noteLines(vault, id)) seen.set(runKey(vault, id), null)
}

/** A run stopped recording. The last one out clears the notes. */
export function recordingEnded(vault: string, id: string): void {
    // one that began there is taken away whatever the rules say by now: left behind, it would have each save noted there
    const isThere = isMarker(join(recDir(vault), id))
    seen.delete(runKey(vault, id))
    markers.delete(runKey(vault, id))
    inDaemonFolder(vault, recDir(vault), () => rmSync(id, { force: true }), () => isThere)
    const clear = () => {
        try {
            rmdirSync(RECORDING) // fails while another run is still recording
            dropNotes()
        } catch {
            /* another run is recording, or the folder is already gone */
        }
    }
    inDaemonFolder(vault, stateDir(vault), clear, () => isThere)
    rmSync(join(keptRecDir(vault), id), { force: true })
    if (!holdsMarker(recDir(vault)) && !holdsMarker(keptRecDir(vault))) dropKept(keptDir(vault))
}

/** Forget every recording and every note: the daemon calls it when it starts, since a run that was
 *  killed never ended its own. */
export function clearRecordings(vault: string): void {
    const isLeft = () => {
        try {
            return !lstatSync(recDir(vault)).isSymbolicLink() && holdsMarker(recDir(vault))
        } catch {
            return false
        }
    }
    const clear = () => {
        try {
            if (lstatSync(RECORDING).isSymbolicLink()) unlinkSync(RECORDING)
            else {
                // `.daemon/state` may be a link to a folder that holds something else
                for (const name of readdirSync(RECORDING)) if (isMarker(join(RECORDING, name))) rmSync(join(RECORDING, name), { force: true })
                rmdirSync(RECORDING)
            }
        } catch {
            /* it is not there, or holds something else */
        }
        dropNotes()
    }
    // as in recordingEnded: a run that began there is ended there
    const wasLeft = isLeft()
    inDaemonFolder(vault, stateDir(vault), clear, () => wasLeft)
    dropKept(keptDir(vault))
}

/** Whether the file at `path` holds what {@link recordingStarted} writes, or nothing, as one that was cut off does. */
function isMarker(path: string): boolean {
    try {
        const at = lstatSync(path)
        return at.isFile() && at.size < 64 && (at.size === 0 ? /^[0-9a-z]{9}-[0-9a-z]{10}$/.test(basename(path)) : /^\d{13}( \d+)?$/.test(readFileSync(path, 'utf8')))
    } catch {
        return false
    }
}

/** Whether a run is recorded in the folder `dir`: any other file there is none of ours. */
function holdsMarker(dir: string): boolean {
    try {
        return readdirSync(dir).some(name => isMarker(join(dir, name)))
    } catch {
        return false
    }
}

function hasMarkers(dir: string): boolean {
    try {
        return readdirSync(dir).length > 0
    } catch {
        return false
    }
}

/** Whether the run `id` is recording now: a marker of it exists and the process that wrote that lives. */
export const recordingActive = (vault: string, id: string): boolean => markersOf(vault, id).some(isLive)

function isLive(marker: string): boolean {
    // a pipe in its place is never read
    if (!isMarker(marker)) return false
    try {
        const age = Date.now() - statSync(marker).mtimeMs
        const pid = Number(readFileSync(marker, 'utf8').split(' ')[1])
        if (!Number.isInteger(pid) || pid <= 0) return age < STALE_MS
        return age < STALE_LIVE_MS && pidAlive(pid)
    } catch {
        return false
    }
}

/** Some run is recording. Drops the markers of dead recorders on the way. */
function anyRecording(vault: string): boolean {
    const names = [recDir(vault), keptRecDir(vault)].flatMap(dir => {
        try {
            return readdirSync(dir).filter(name => isMarker(join(dir, name)))
        } catch {
            return []
        }
    })
    let live = false
    for (const name of new Set(names)) {
        if (recordingActive(vault, name)) live = true
        else recordingEnded(vault, name)
    }
    return live
}

let counter = 0
const noteId = () => `${process.pid}-${(counter += 1)}-${Math.random().toString(36).slice(2, 6)}`

/** Adds the line `o` to the notes; `run` is the run it is for, when it is for one alone. */
function append(vault: string, o: object, run?: string): void {
    const line = `${JSON.stringify(o)}\n`
    try {
        // the folder is there while a run is recorded, so none is made here
        appendFileSync(join(keptDir(vault), WRITES), line, { mode: 0o600 })
    } catch {
        /* no run is recorded, or a daemon of an earlier version does it */
    }
    const add = () => {
        // one that takes no line does not keep the other from it
        for (const file of [WRITES, SHARED_WRITES])
            try {
                if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(file)
                appendHere(file, line)
            } catch {
                /* a reader takes a file that cannot be written for one that may lack a save */
            }
    }
    try {
        // where the run began, whatever the rules say by now; a folder that a link leads to since has no marker of it
        const isRunThere = () => (run === undefined ? holdsMarker(RECORDING) : isMarker(join(RECORDING, run)))
        inDaemonFolder(vault, stateDir(vault), add, isRunThere)
    } catch {
        /* the state folder vanished with the last recording: nothing is listening */
    }
}

/** Tells the file at `path` from another one at the same place later; null where there is none. With `isStill`, from itself
 *  after a move too. */
function identityOf(path: string, isStill = false): string | null {
    try {
        const st = statSync(path)
        return `${st.ino}:${st.birthtimeMs}${isStill ? `:${st.ctimeMs}` : ''}`
    } catch {
        return null
    }
}

/** Which notes files of this process are there now. The last run out removes them, and the next one starts others. A daemon
 *  of an earlier version then drops the shared file alone. */
const notesFiles = (vault: string) => [join(stateDir(vault), WRITES), join(stateDir(vault), SHARED_WRITES), join(keptDir(vault), WRITES)].map(path => identityOf(path))

/** `paths` in every spelling; `['']` (anything) when there are none or one of them is not a path. */
function notedPaths(vault: string, paths: readonly unknown[]): string[] {
    const out = new Set<string>()
    for (const p of paths) {
        if (typeof p !== 'string' || normalizeWritePath(p) === '') return ['']
        out.add(normalizeWritePath(p))
        for (const rel of vaultSpellings(vault, join(vault, p))) out.add(rel)
    }
    return out.size === 0 || out.has('') ? [''] : [...out]
}

/**
 * The app is about to write `paths` (vault-relative; none = unknown, so anything). Returns the
 * function to call once the write is over, or undefined when no run is recording. With nothing
 * recording the cost is one existence check. A write that can take more than a moment goes through
 * `beginLongUserWrite`, which also sees a run that starts in the middle of it.
 */
export function beginUserWrite(vault: string, paths: string[]): (() => void) | undefined {
    if (!isRecording(vault)) return undefined
    const writes = openUserWrites(vault)
    writes.add(paths)
    return writes.end
}

/** Whether a run of the daemon in `vault` is recorded now. */
export const isRecording = (vault: string): boolean => (existsSync(recDir(vault)) || existsSync(keptRecDir(vault))) && anyRecording(vault)

export type OpenWrites = {
    /** The person is about to write `paths` too (as in {@link beginUserWrite}). */
    add: (paths: string[]) => void
    /** All of them are over. */
    end: () => void
}

/** Notes of writes that come one after another and end together, of any number: those of one command. A run that starts in
 *  the middle is told of all that came before. */
export function openUserWrites(vault: string): OpenWrites {
    const notes: { n: string; b: number; p: string[] }[] = []
    /** The files that the notes are in. */
    let files: (string | null)[] = []
    const isThere = () => {
        const now = notesFiles(vault)
        return files.some(f => f !== null) && files.every((f, i) => f === now[i])
    }
    // The notes are written again when the runs that were listening ended and another one started
    const put = (added?: (typeof notes)[number]) => {
        if (isThere()) return added && append(vault, { ...added, w: commandWriter() })
        if (!isRecording(vault)) return
        for (const note of notes) append(vault, { ...note, w: commandWriter() })
        files = notesFiles(vault)
    }
    const watch = setInterval(put, WATCH_MS)
    watch.unref?.()
    let ended = false
    return {
        add: paths => {
            const note = { n: noteId(), b: Date.now(), p: notedPaths(vault, paths) }
            notes.push(note)
            put(note)
        },
        end: () => {
            if (ended) return
            ended = true
            clearInterval(watch)
            put()
            const now = notesFiles(vault)
            if (files.some((f, i) => f !== null && f === now[i])) for (const { n } of notes) append(vault, { n, e: Date.now() })
        },
    }
}

/** The guard of a run that goes on put `paths` back as the run found them. Nobody else changed them, but it is no change of
 *  the run's either. */
export function notePutBack(vault: string, paths: string[]): void {
    if (!isRecording(vault)) return
    const now = Date.now()
    append(vault, { n: noteId(), b: now, e: now, p: notedPaths(vault, paths), g: true })
}
/** Keep a write of any length noted: `begin` (a `beginUserWrite`) is asked at once, again while no
 *  run is recording, and once more at the end. Call the result when the write is over. */
export function watchUserWrite(begin: () => (() => void) | undefined): () => void {
    let end = begin()
    const watch = end
        ? undefined
        : setInterval(() => {
              end = begin()
              if (end) clearInterval(watch)
          }, WATCH_MS)
    watch?.unref?.()
    let ended = false
    return () => {
        if (ended) return
        ended = true
        clearInterval(watch)
        ;(end ?? begin())?.()
    }
}

/** `beginUserWrite` for work that can outlast a save: a calendar sync, a transcription. */
export function beginLongUserWrite(vault: string, paths: string[]): () => void {
    return watchUserWrite(() => beginUserWrite(vault, paths))
}

/** The run `run` has a tool call open that writes exactly `paths` (normalized spellings), since
 *  `fromMs`. `putsBack`: it puts back what the run changed. Returns the function to call once the call is over. */
export function noteToolWindow(
    vault: string,
    run: string,
    paths: string[],
    fromMs: number = Date.now(),
    putsBack = false,
): () => void {
    const n = noteId()
    append(vault, { n, b: fromMs, p: paths, r: run, ...(putsBack && { g: true }) }, run)
    let ended = false
    return () => {
        if (ended) return
        ended = true
        append(vault, { n, e: Date.now() }, run)
    }
}

/** The app saved `paths` (vault-relative) just now. */
export function noteUserWrite(vault: string, paths: string[]): void {
    beginUserWrite(vault, paths)?.()
}

/** `g`: what was changed is put back there. `w`: what the command that wrote it was started by. */
type Note = { b: number; e: number; p: string[]; r?: string; g?: boolean; w?: CommandWriter }

const isGone = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** The lines of every process's notes, those in the vault and those on this computer apart; those of one process are in
 *  the order it wrote them. Null when some of them
 *  cannot be read or written, or are gone since `run` looked last, so nobody can say what they tell. */
function noteLines(vault: string, run?: string): string[][] | null {
    const dir = stateDir(vault)
    const kept = keptDir(vault)
    const paths: { path: string; to: string[] }[] = []
    const lines: string[][] = [[], []]
    for (const [i, from] of [dir, kept].entries()) {
        try {
            paths.push(...readdirSync(from).filter(isNotes).map(name => ({ path: join(from, name), to: lines[i]! })))
        } catch (e) {
            if (!isGone(e)) return null
        }
    }
    const texts = new Map<string, string>()
    if (!isWritable(dir)) return null
    for (const { path, to } of paths) {
        try {
            // with a folder or a pipe in its place, or one that takes no line, a save could not be noted
            if (!statSync(path).isFile() || !isWritable(path)) return null
            const text = readPlainSync(path)
            texts.set(path, text)
            to.push(...text.split('\n'))
        } catch (e) {
            if (!isGone(e)) return null // gone: with the last recording
        }
    }
    if (run === undefined) return lines
    const key = runKey(vault, run)
    const before = seen.get(key)
    // for the rest of the run: the lines that went may tell of any moment of it
    if (before === null || [...(before ?? [])].some(([path, text]) => !texts.get(path)?.startsWith(text))) {
        seen.set(key, null)
        return null
    }
    seen.set(key, texts)
    return lines
}

function isWritable(path: string): boolean {
    try {
        accessSync(path, constants.W_OK)
        return true
    } catch (e) {
        return isGone(e)
    }
}

/** What each notes file, by its path, held when a run this process records last looked; null once one was gone, or began with something
 *  else, which only a script of the run makes it while the run goes on. */
const seen = new Map<string, Map<string, string> | null>()
/** Which files the markers of each run that this process records were when it began. */
const markers = new Map<string, (string | null)[]>()

/** What syncs a vault can touch the marker there. */
const markerIds = (vault: string, id: string) => markersOf(vault, id).map((path, i) => identityOf(path, i === 1))

/** Whether the run `id` has the markers it began with. One that was gone for a while was not there for a save to see. */
const hasOwnMarkers = (vault: string, id: string): boolean => {
    const now = markerIds(vault, id)
    // one that this process did not begin, as in a test of the notes alone, has only to be there
    const began = markers.get(runKey(vault, id)) ?? [now[0]!, null]
    return now[0] !== null && began.every((was, i) => was === null || was === now[i])
}
const runKey = (vault: string, run: string) => `${vault}\0${run}`

/** The notes whose range meets `fromMs`..`toMs` (inclusive). One still open counts until it ends. */
function notesBetween(vault: string, fromMs: number, toMs: number, run?: string): Note[] {
    const anything: Note[] = [{ b: fromMs, e: toMs, p: [''] }]
    // led out since the run began, so no save was noted: any change may be the person's
    if (!isDaemonFolder(vault, stateDir(vault))) return anything
    // without its marker no save is noted, by an app of an earlier version or by any: what is there again now was away
    if (run !== undefined && !hasOwnMarkers(vault, run)) {
        if (markers.has(runKey(vault, run))) seen.set(runKey(vault, run), null)
        return anything
    }
    const told = noteLines(vault, run)?.map(notesIn)
    if (!told || told.includes(null)) return anything
    return told.flatMap(notes => notes ?? []).filter(w => w.b <= toMs && w.e >= fromMs)
}

/** The notes that `lines` tell of; null with a line that is cut off. */
function notesIn(lines: string[]): Note[] | null {
    const notes = new Map<string, Note>()
    for (const line of lines) {
        if (!line) continue
        let o: { n?: string; b?: number; e?: number; p?: string[]; r?: string; g?: boolean; w?: unknown }
        try {
            o = JSON.parse(line)
        } catch {
            if (line.startsWith('{')) return null // a note cut off says nothing of the save it was for
            continue
        }
        if (typeof o.n !== 'string') continue
        // each is there twice, and the shared file may have lost the line that ends it
        if (typeof o.b === 'number' && Array.isArray(o.p)) {
            if (!notes.has(o.n)) notes.set(o.n, { b: o.b, e: typeof o.e === 'number' ? o.e : Number.POSITIVE_INFINITY, p: o.p, r: o.r, g: o.g, w: asWriter(o.w) })
        } else if (typeof o.e === 'number') {
            const w = notes.get(o.n)
            if (w) w.e = o.e
        }
    }
    for (const [n, w] of notes) if (w.e === Number.POSITIVE_INFINITY) w.e = endedAt(n)
    return [...notes.values()]
}

/** When each note whose process ended without saying so was first seen to be over. */
const goneAt = new Map<string, number>()

/** When an open note `n` ended: its process may have been killed, and what it wrote is there by then. */
function endedAt(n: string): number {
    const pid = Number(/^(\d+)-/.exec(n)?.[1])
    if (!Number.isSafeInteger(pid) || pid <= 0 || pidAlive(pid)) return Number.POSITIVE_INFINITY
    if (!goneAt.has(n)) goneAt.set(n, Date.now())
    return goneAt.get(n)!
}

/** Paths the app was writing at any moment between `fromMs` and `toMs` (inclusive), normalized. A
 *  write still open counts until it ends. */
export function userWritesBetween(vault: string, fromMs: number, toMs: number): Set<string> {
    return new Set(
        notesBetween(vault, fromMs, toMs)
            .filter(w => w.r === undefined)
            .flatMap(w => w.p),
    )
}

export type OtherWrites = {
    /** Whether a change to a vault-relative path can be someone else's: the app was writing it, or another run had a file tool
     *  open on it. A write in the app also covers what a move or a delete carries along: the file's ink, its companion note,
     *  and the trash. */
    isOthers: (path: string) => boolean
    /** Whether that path was put back meanwhile as a run found it. */
    isPutBack: (path: string) => boolean
}

/** Whether a command that noted a write as the person's was started by a session of the daemon. */
export type IsOfSession = (writer: CommandWriter) => boolean

/** Who else than the run `run` wrote between `fromMs` and `toMs`. */
export function otherWritesBetween(vault: string, run: string, fromMs: number, toMs: number, isOfSession: IsOfSession = () => false): OtherWrites {
    const written = new Set<string>()
    const putBack = new Set<string>()
    for (const w of notesBetween(vault, fromMs, toMs, run)) {
        if (w.r === run || (w.w && isOfSession(w.w))) continue
        for (const p of w.p) {
            if (w.g) {
                // a link can lead the folder that was put back to the whole vault
                if (p !== '') putBack.add(p)
                continue
            }
            written.add(p)
            if (w.r !== undefined || p === '') continue
            for (const carried of [...sidecarsOf(p), '.trash']) written.add(carried)
        }
    }
    return { isOthers: coverer(written), isPutBack: coverer(putBack) }
}

/** {@link OtherWrites.isOthers} alone. */
export const othersWroteBetween = (vault: string, run: string, fromMs: number, toMs: number) => otherWritesBetween(vault, run, fromMs, toMs).isOthers
