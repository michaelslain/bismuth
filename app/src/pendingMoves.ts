// app/src/pendingMoves.ts
//
// Moving a note or a folder from the app: the open tabs go to the new path at once and the file follows. In
// between a read at the new path finds nothing, and a save there makes a second file that the move then stops
// at, so both wait for the move to be over (api.ts, by the log in editor/moveTrail.ts). The move is in the log
// before the tabs are told, as they read the new path while they are being told.
import { beginMove, moveMark, settledPath } from './editor/moveTrail'

/** Send the open tabs from `from` to `to` (`bismuth-moved`), then run `move`. When it fails the tabs are sent
 *  back to where their files are, and it rejects with what `move` threw. Both events hold what was `asked`. */
export async function moveOpen(from: string, to: string, move: () => Promise<unknown>): Promise<void> {
    const asked = { from, to }
    const entry = beginMove(from, to)
    try {
        window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from, to, asked } }))
        await move()
        entry.land()
    } catch (e) {
        window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { ...entry.fail(), failed: true, asked } }))
        throw e
    } finally {
        entry.release()
    }
}

/** Settles once no move is bringing `path` any more. Undefined when no move is. */
export function moveOver(path: string): Promise<unknown> | undefined {
    const at = settledPath(path, moveMark())
    return typeof at === 'string' ? undefined : at
}
