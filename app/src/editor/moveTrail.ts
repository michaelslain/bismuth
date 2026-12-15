// app/src/editor/moveTrail.ts
//
// Where a note went. A save of a buffer can still be on its way when the note moves (a rename in the
// app, or `bismuth move` from a shell, both announced as `bismuth-moved`): it read the file at the old
// path, and by the time it writes, that path is gone. Writing there anyway brings the old path back
// with the typing in it, and the moved note lacks it. The saver asks this trail where the note is now
// and writes there instead (bufferSaver.ts).
//
// Only moves made after a mark count, so a save follows the moves of its own buffer's lifetime and
// never a move of an older note that happened to have the same name.

type Move = { seq: number; from: string; to: string }

const moves: Move[] = []
let seq = 0

/** The position a later `followMoves` counts from. */
export function moveMark(): number {
    return seq
}

/** Record that `from` (a note, or a folder and everything under it) now lives at `to`. */
export function recordMove(from: string, to: string): void {
    if (!from || !to || from === to) return
    moves.push({ seq: ++seq, from, to })
}

/** Where `path` is now, after every move recorded since `mark`, in order. */
export function followMoves(path: string, mark: number): string {
    let at = path
    for (const m of moves) {
        if (m.seq <= mark) continue
        if (at === m.from) at = m.to
        else if (at.startsWith(m.from + '/')) at = m.to + at.slice(m.from.length)
    }
    return at
}

/** Tests only: forget every move. */
export function resetMoveTrail(): void {
    moves.length = 0
    seq = 0
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('bismuth-moved', e => {
        const d = (e as CustomEvent<{ from?: unknown; to?: unknown }>).detail
        if (typeof d?.from === 'string' && typeof d?.to === 'string') recordMove(d.from, d.to)
    })
}
