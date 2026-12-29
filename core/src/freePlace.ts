// core/src/freePlace.ts
// Where an agent's `bismuth` makes a new file outside the vault without a question (outsideWrite.ts): the system's temp
// folders, where the agent's own shell writes too. Only a new file: one that is there may be the person's, and is asked
// about as anywhere else.
import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { findVaultRoot } from './findVaultRoot'
import { touchesOwnFolder } from './outsideWriteStore'

const realOr = (path: string): string => {
    try {
        return realpathSync.native(path)
    } catch {
        return path
    }
}

/** The temp folder that macOS gives each user. */
const MAC_TEMP = /^(\/private\/var\/folders\/[^/]+\/[^/]+\/T)\//

/** The temp folder that `landing` is in. Named here and not taken from `$TMPDIR`, which whoever starts the command
 *  sets. `BISMUTH_ASK_IN_TEMP` takes them off, for tests, whose folders are all in one. */
function freeFolderOf(landing: string): string | undefined {
    if (process.env.BISMUTH_ASK_IN_TEMP) return undefined
    const temps = process.platform === 'win32' ? [join(realOr(homedir()), 'AppData', 'Local', 'Temp')] : ['/tmp', '/var/tmp'].map(realOr)
    const mac = process.platform === 'darwin' ? MAC_TEMP.exec(landing)?.[1] : undefined
    return mac ?? temps.find(f => landing.startsWith(f + sep))
}

/** Whether nothing is at `path`. False when that cannot be told. */
function isNothingAt(path: string): boolean {
    try {
        return lstatSync(path, { throwIfNoEntry: false }) === undefined
    } catch {
        return false
    }
}

/** Whether a name in the path `rel` starts with a dot. */
export const hasHiddenName = (rel: string): boolean => rel.split(sep).some(name => name.startsWith('.'))

/** Whether an agent may make something at `landing`, a path with every link followed, without a question. Not by a name
 *  that starts with a dot, which programs take their orders from, and not in another vault. */
export function isFreePlace(landing: string): boolean {
    const folder = freeFolderOf(landing)
    if (folder === undefined || hasHiddenName(relative(folder, landing))) return false
    return isNothingAt(landing) && !touchesOwnFolder(landing) && findVaultRoot(landing) === null
}
