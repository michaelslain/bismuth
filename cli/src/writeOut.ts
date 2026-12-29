// cli/src/writeOut.ts
// The file a command is told to write, such as the `--out` of a render: anywhere on the disk, by a path that a script can
// lead into a hidden folder after the arguments were checked.
import { resolve } from 'node:path'
import { writeChecked } from '../../core/src/checkedWrite'
import { createError } from '../../core/src/error'
import { checkedMove } from '../../core/src/noteWriteLock'
import { guardedVaults } from '../../core/src/outsideWrite'
import { cliGateChannel, closedByLink } from '../../core/src/visibilityCliGate'

/** Runs `work`, which writes the files at `paths`, with each of them checked against what the vaults hide and held to
 *  where it leads now. `replaces` is for a new file that takes the place of the path, also of a link there: that asks
 *  for no yes to write where it leads, and is refused where that is hidden, since the new file may be made from what is
 *  there. The person's own command is not checked. */
export async function writingTo<T>(paths: string[], work: () => T | Promise<T>, { replaces = false } = {}): Promise<T> {
    const files = paths.map(p => resolve(p))
    const [first, ...rest] = guardedVaults()
    const channel = cliGateChannel()
    if (replaces && channel)
        for (const vault of guardedVaults())
            if ((await closedByLink(vault, files, channel)) !== undefined) throw createError('NOTE_NOT_VISIBLE', 'refused: a link there leads to files that are off-limits to this agent', 403)
    const within = (vault: string | undefined, others: string[]): Promise<T> =>
        vault === undefined ? Promise.resolve().then(work) : checkedMove(vault, files, () => within(others[0], others.slice(1)), { moves: replaces })
    return within(first, rest)
}

/** Writes `bytes` to the file at `path`, as {@link writingTo} has it. */
export const writeOut = (path: string, bytes: string | Uint8Array): Promise<void> => writingTo([path], () => writeChecked(path, bytes))
