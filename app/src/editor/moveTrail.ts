// app/src/editor/moveTrail.ts
//
// Where a file went. A save of a buffer can still be on its way when the note moves (a rename in the
// app, or `bismuth move` from a shell, both announced as `bismuth-moved`): it read the file at the old
// path, and by the time it writes, that path is gone. Writing there anyway brings the old path back
// with the typing in it, and the moved note lacks it. The saver asks this trail where the note is now
// and writes there instead (bufferSaver.ts).
//
// A holder of a file remembers the path it had and the mark of that moment, and never the path of now: for as
// long as a move is under way two files can have one name, the one that is there and the one that asked for it,
// and only where each came from tells them apart. Where it is now is a replay of the log from there, so a move
// that fails is left out of it, whatever came after it. A name taken while a move is bringing a file to it is
// taken for that file. With none under way a name is just the file that has it.

import { companionPathFor, inkSidecarFor, isCompanionable } from '../../../core/src/fileKinds'
import { isUnder } from '../fileTreeOps'
import { movedPath } from '../movedPath'

/** A path, and when the file had it. */
type Origin = { path: string; seq: number }
type Move = { seq: number; from: string; to: string; outside: boolean; failed?: boolean; landed?: Promise<void> }
/** What the app has deleted: a save still waiting to be sent must not bring it back. */
type Deletion = { seq: number; gone: string }

const log: (Move | Deletion)[] = []
let seq = 0

/** A move under way, and the moment it was asked for. `shown`: where the tabs it sent on are, which each move
 *  told since may have changed. */
type Coming = { shown: string; move: Move; asked: MoveMark }
let coming: Coming[] = []

/** Whether a move or a delete of `root` takes `path` along: it, what is in it, and the tags note and ink of a
 *  file, which core moves with the file they belong to. */
const carries = (path: string, root: string): boolean =>
    isUnder(path, root) ||
    (isCompanionable(root) && path === companionPathFor(root)) ||
    ((isCompanionable(root) || root.endsWith('.md')) && path === inkSidecarFor(root))

/** A moment: a place in the log, and the moves that were under way then. */
export type MoveMark = { seq: number; coming: readonly Coming[] }

export function moveMark(): MoveMark {
    return { seq, coming: coming.map(c => ({ ...c })) }
}

/** Where the file that had `path` at `mark` came from: back by the last move under way then that brought the
 *  name, and on from there as it was when that move was asked for. */
function originOf(path: string, mark: MoveMark): Origin {
    const by = mark.coming.findLast(c => carries(path, c.shown))
    return by ? originOf(by.move.from + path.slice(by.shown.length), by.asked) : { path, seq: mark.seq }
}

/** The tabs under `from` are sent to `to`. */
const told = (from: string, to: string): void => {
    for (const c of coming) c.shown = movedPath(c.shown, from, to)
}

/** Record that `from` (a note, or a folder and everything under it) now lives at `to`. `outside`: renamed
 *  outside the app, so the file is there already; a move the app or a shell asks for is told before it is made. */
export function recordMove(from: string, to: string, outside = false): void {
    if (!from || !to || from === to) return
    told(from, to)
    log.push({ seq: ++seq, from, to, outside })
}

export function recordDeletion(path: string): void {
    log.push({ seq: ++seq, gone: path })
}

/** Record a move that is under way. Its file counts as moved until `fail`, which returns the way back for the
 *  tabs: from where they are to where the file is, both of which later moves may have changed. `release` lets
 *  whoever waits for the move go on. */
export function beginMove(from: string, to: string): { land(): void; fail(): { from: string; to: string }; release(): void } {
    let release!: () => void
    const landed = new Promise<void>(resolve => (release = resolve))
    const asked = moveMark()
    const move: Move = { seq: ++seq, from, to, outside: false, landed }
    const entry: Coming = { shown: to, move, asked }
    told(from, to)
    log.push(move)
    coming.push(entry)
    const over = () => void (coming = coming.filter(c => c !== entry))
    return {
        land: over,
        fail() {
            over()
            move.failed = true
            const back = { from: entry.shown, to: replay(originOf(from, asked)).at }
            told(back.from, back.to)
            return back
        },
        release,
    }
}

/** What happened to a file since it was at `origin`. */
function replay(origin: Origin): { at: string; gone: boolean; last?: Move; waits?: Promise<void> } {
    let at = origin.path
    let gone = false
    let last: Move | undefined
    let waits: Promise<void> | undefined
    for (const m of log) {
        if (m.seq <= origin.seq) continue
        if ('gone' in m) {
            gone ||= carries(at, m.gone)
        } else if (!m.failed && carries(at, m.from)) {
            at = m.to + at.slice(m.from.length)
            last = m
            if (coming.some(c => c.move === m)) waits ??= m.landed
        }
    }
    return { at, gone, last, waits }
}

/** Where the file that had `path` at `mark` is now. One whose move is under way is where it is going. */
export const followMoves = (path: string, mark: MoveMark): string => replay(originOf(path, mark)).at

/** The same once every move that takes it along is over, a later one too: a promise while one is not. */
export function settledPath(path: string, mark: MoveMark): string | Promise<string> {
    const { at, waits } = replay(originOf(path, mark))
    return waits ? waits.then(() => settledPath(path, mark)) : at
}

/** Whether the file that had `path` at `mark`, or a folder it was in, has been deleted in the app since. */
export const deletedSince = (path: string, mark: MoveMark): boolean => replay(originOf(path, mark)).gone

/** Where `path` is now when it was renamed outside the app since `mark`, else null. */
export function renamedSince(path: string, mark: MoveMark): string | null {
    const { at, last } = replay(originOf(path, mark))
    return at !== path && last?.outside ? at : null
}

/** A file somebody keeps open while its path changes. */
export type HeldFile = {
    /** The path it had when it was opened, and when that was: what a write of it goes by (`api.write`). */
    path: string
    mark: MoveMark
    at(): string
    deleted(): boolean
    /** For a pane that shows `to` now: whether that is this file, moved, so what the pane holds is still right.
     *  Not after a rename made outside the app, when another file may have either name. */
    isAt(to: string): boolean
}

export function holdFile(path: string): HeldFile {
    const mark = moveMark()
    return {
        path,
        mark,
        at: () => followMoves(path, mark),
        deleted: () => deletedSince(path, mark),
        isAt(to) {
            const { at, last } = replay(originOf(path, mark))
            return at === to && !last?.outside
        },
    }
}

/** Tests only: forget everything. */
export function resetMoveTrail(): void {
    log.length = 0
    coming = []
    seq = 0
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('bismuth-moved', e => {
        const d = (e as CustomEvent<{ from?: unknown; to?: unknown; outside?: unknown; asked?: unknown }>).detail
        // one with `asked` is in the log already (pendingMoves.ts)
        if (typeof d?.from === 'string' && typeof d?.to === 'string' && !d.asked) recordMove(d.from, d.to, d.outside === true)
    })
    window.addEventListener('bismuth-deleted', e => {
        const path = (e as CustomEvent<unknown>).detail
        if (typeof path === 'string') recordDeletion(path)
    })
}
