import { beginLongUserWrite } from '../daemonRuns/userWrites'
import { notingWrites } from '../definitionNotes'

/**
 * Run `write` for an owner-channel route that changes vault files outside `mutatingHandler`, noting
 * `paths` (vault-relative; empty = anything) as the person's own write while it runs, so a daemon
 * run recording at the same time does not count the change as its own. Wrap only inside `ownerOnly`:
 * the note is for the person at the app, never for an agent.
 */
export async function ownerWrite<T>(
    vault: string,
    paths: string[],
    write: () => Promise<T> | T,
): Promise<T> {
    const end = beginLongUserWrite(vault, paths)
    try {
        return await notingWrites(vault, paths, write)
    } finally {
        end()
    }
}
