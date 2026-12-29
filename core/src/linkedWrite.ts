// core/src/linkedWrite.ts
// Keeps an agent's `bismuth` from writing a note through a link to a place that is closed to it. The CLI gate checks
// the paths in the arguments; a command that picks its note itself, such as `bismuth jot`, names none there.
import { resolve } from 'node:path'
import { AppError } from './error'
import { checkEveryHold, noteLockName, vaultRelative } from './noteWriteLock'
import { checkOutsideWrite, pinLanding } from './outsideWrite'
import { SETTINGS_FILE } from './settings'
import { namesProtected } from './strayLink'
import type { DenyEntry, VisibilityChannel } from './visibility'
import { closedByLink, isClosedLanding } from './visibilityCliGate'
import { agentDenyEntries } from './visibilityFilter'

/** Has every note this process writes checked, for a process that works for an agent: one that a link leads to a
 *  place closed to `channel` is refused. The error does not name it: an agent is never told what it cannot see.
 *  `oneCommand` is for a process that ends with its command, which reads the vault once for all its writes. */
export function guardLinkedWrites(channel: VisibilityChannel, { oneCommand = false } = {}): void {
    const listOf = (vault: string): (() => Promise<DenyEntry[]>) | undefined => (oneCommand ? () => agentDenyEntries(vault) : undefined)
    checkEveryHold(async (root, rel, { moves }) => {
        // looked up once: the writes that follow must land there
        const pin = pinLanding(resolve(root, rel), { moves })
        try {
            await check(root, rel, pin?.landing, moves)
        } catch (e) {
            pin?.release()
            throw e
        }
        return pin?.release
    })
    async function check(root: string, rel: string, landing: string | undefined, moves: boolean): Promise<void> {
        const byLink = () => new AppError('NOTE_NOT_VISIBLE', 'refused: a link there leads to files that are off-limits to this agent', 403)
        // `.settings` is no note a command picks: the few that write it have a check of their own, and it may be a link
        if (rel !== SETTINGS_FILE && landing !== undefined && (await isClosedLanding(root, rel, landing, channel, listOf(root)))) throw byLink()
        // the rest is for the rename itself to check
        if (moves) return
        if (rel !== SETTINGS_FILE && (await closedByLink(root, [rel], channel, listOf(root))) !== undefined) throw byLink()
        // nor is a definition of a process: a note that a setting picks may name one
        if (namesProtected(noteLockName(vaultRelative(root, rel))) && rel !== SETTINGS_FILE)
            throw new AppError('NOTE_NOT_VISIBLE', 'refused: that is a file that is off-limits to this agent', 403)
        checkOutsideWrite(resolve(root, rel), { ahead: true, own: true })
    }
}
