// The files of the daemon's own folders that a link leads to a place closed to an agent. A script can leave one in
// place of a cron, a page or a log, so that whoever reads the folder reads a hidden note. Each reader passes by just
// that file and goes on with the others. A whole FOLDER that leads into a hidden place is not this module's: it is
// refused as a whole (visibilityCliGate.ts, daemonFolders.ts).
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { VisibilityChannel } from './visibility'
import { closedLinks } from './visibilityCliGate'

/** Where the daemon's readers look for files by themselves. */
const FOLDERS = [
    '.daemon/crons',
    '.daemon/crons/.triggers',
    '.daemon/logs',
    '.daemon/pages',
    '.daemon/pages/.state',
    '.daemon/pages/.triggers',
]

const realOf = (path: string): string | undefined => {
    try {
        return realpathSync.native(path)
    } catch {
        return undefined
    }
}

/** Whether the file is a link itself, or its folder is reached through one. */
const isLinked = (vault: string, rel: string): boolean => {
    if (lstatSync(join(vault, rel), { throwIfNoEntry: false })?.isSymbolicLink()) return true
    const folder = realOf(join(vault, dirname(rel)))
    return folder !== undefined && folder !== join(realOf(vault) ?? vault, dirname(rel))
}

/** Those of `rels`, paths in the vault, that a link, their own or their folder's, leads to a place closed to `channel`. All that
 *  are linked where that cannot be told. */
export async function closedFiles(vault: string, rels: string[], channel: VisibilityChannel): Promise<string[]> {
    const links = rels.filter(rel => isLinked(vault, rel))
    if (links.length === 0) return []
    try {
        return await closedLinks(vault, links, channel)
    } catch {
        return links
    }
}

/** The files of the daemon's own folders that a reader for `channel` passes by, as vault-relative paths. */
export async function linkedAway(vault: string, channel: VisibilityChannel): Promise<string[]> {
    const rels = FOLDERS.flatMap(folder => {
        try {
            return readdirSync(join(vault, folder)).map(name => `${folder}/${name}`)
        } catch {
            return []
        }
    })
    return closedFiles(vault, rels, channel)
}
