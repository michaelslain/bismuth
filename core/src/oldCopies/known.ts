// The state of one vault on the disk (state.ts says what is in it). Apart from it, so that the error log and the daemon can
// ask whether a vault hides anything without loading what reads its notes.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from '../atomicWrite'
import { vaultCacheKey } from '../bismuthHome'
import { realOr } from '../visibility'
import { hasClosed, oldCopiesFolder, readState, type State } from './places'

const fileOf = (vault: string) => join(oldCopiesFolder(), `${vaultCacheKey(realOr(vault))}.json`)

export const loadState = (vault: string): State | null => readState(fileOf(vault))
export function saveState(s: State): void {
    mkdirSync(oldCopiesFolder(), { recursive: true, mode: 0o700 })
    writeFileAtomicSync(fileOf(s.vault), JSON.stringify(s), { mode: 0o600 })
}

/** Whether the vault hid something at the last look. */
export function hidesSomething(vault: string): boolean {
    const s = loadState(vault)
    return s !== null && hasClosed(s)
}
