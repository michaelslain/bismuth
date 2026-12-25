// app/src/pendingMoves.ts
//
// Moving a note or a folder from the app: the open tabs go to the new path at once and the file follows. In
// between a read at the new path finds nothing, and a save there makes a second file that the move then stops
// at, so both wait for the move to be over (api.ts). The hold is there before the tabs are told, as they
// read the new path while they are being told.
import { isUnder } from './fileTreeOps'
import { movedPath } from './movedPath'

type Move = { from: string; to: string; landed: Promise<boolean> }
/** Every move asked for, in order. */
const moves: Move[] = []
const pending = new Set<Move>()

/** Send the open tabs from `from` to `to` (`bismuth-moved`), then run `move`. When it fails the tabs are sent
 *  back, and it rejects with what `move` threw. */
export async function moveOpen(from: string, to: string, move: () => Promise<unknown>): Promise<void> {
    let settle!: (landed: boolean) => void
    const entry: Move = { from, to, landed: new Promise(resolve => (settle = resolve)) }
    moves.push(entry)
    pending.add(entry)
    const release = (landed: boolean) => {
        pending.delete(entry)
        settle(landed)
    }
    try {
        window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from, to } }))
        await move()
    } catch (e) {
        window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from: to, to: from, failed: true } }))
        release(false)
        throw e
    }
    release(true)
}

/** Settles once no move is bringing `path` any more, with where its file is then: `path`, or where it stayed
 *  when the move failed. Undefined when no move is. */
export function moveOver(path: string): Promise<string> | undefined {
    const now = [...pending]
    return now.some(m => isUnder(path, m.to)) ? whereItStayed(path, now) : undefined
}

/** `moveOver` for a write that has nobody to send it on: it also follows the moves asked for after it. */
export function writeOver(path: string): Promise<string> | undefined {
    const asked = moves.length
    return moveOver(path)?.then(async at => {
        for (let i = asked; i < moves.length; i++) {
            const m = moves[i]!
            if (isUnder(at, m.from) && (await m.landed)) at = movedPath(at, m.from, m.to)
        }
        return at
    })
}

/** Back from the latest move to the first: one that failed left the file at its `from`, which an earlier one
 *  may still be bringing; one that landed put it where it is. */
async function whereItStayed(path: string, asked: Move[]): Promise<string> {
    let at = path
    for (const m of asked.reverse()) {
        if (!isUnder(at, m.to)) continue
        if (await m.landed) break
        at = movedPath(at, m.to, m.from)
    }
    return at
}
