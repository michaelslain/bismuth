// What a snapshot does for the hidden notes it holds, so that at no moment another vault's agent finds them in git's folder.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { withGitLock } from './gitObjects'
import { hiddenNow } from './state'
import { followOldCopies } from './index'
import { hidesSomething } from './known'
import { storeNow } from './history'

const told = (what: string) => (e: unknown) => console.error(`[old copies] ${what} failed:`, e instanceof Error ? e.name : 'unknown')

/** Before a snapshot: puts the text of the hidden notes where it is closed. git writes no object that is there already.
 *  Never throws, and the look after the snapshot closes what this missed. */
export async function storeBeforeSnapshot(dir: string): Promise<void> {
    if (hidesSomething(dir)) await hiddenNow(dir).then(now => storeNow(dir, Object.keys(now.files))).catch(told('storing the hidden notes'))
}

/** Makes a snapshot while no process deletes old copies, which may be about to take what the snapshot names again. */
export async function snapshotInTurn<T>(dir: string, make: () => Promise<T>): Promise<T> {
    return hidesSomething(dir) && existsSync(join(dir, '.git')) ? withGitLock(dir, make) : make()
}

/** After one, in a process with no window. Never throws: the snapshot was made, and the app looks at the vault again. */
export async function closeAfterSnapshot(dir: string): Promise<void> {
    if (hidesSomething(dir)) await followOldCopies(dir).catch(told('the look after a snapshot'))
}
