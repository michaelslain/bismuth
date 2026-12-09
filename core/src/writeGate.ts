// core/src/writeGate.ts
// Which vault paths only the owner may write through `PUT /file`. The owner-only routes already
// guard these areas (`/daemon/*` writes crons and processes, `/mods/*` switches and runs mods,
// `.settings` holds the visibility rules), so a write straight to the file must not reach them
// from an agent channel either. Pure: no fs, no framework.
import { posix } from 'node:path'

/** The top-level vault entries an agent channel may never write through the file route. */
export const OWNER_WRITE_AREAS: readonly string[] = ['.settings', '.daemon', '.mods']

/** `rel` as one vault-relative spelling: backslashes become slashes, `.` and `..` collapse, and a
 *  leading `/` or `./` drops. A path that climbs out of the vault keeps its leading `..`. */
export function normalizeVaultRel(rel: string): string {
    const n = posix.normalize(rel.replace(/\\/g, '/')).replace(/^\/+/, '')
    return n === '.' ? '' : n.replace(/^\.\//, '')
}

/** Whether `rel` sits in an area only the owner may write. Compared without case, because a
 *  case-insensitive volume (the macOS default) opens `.Settings` as `.settings`. */
export function isOwnerWriteArea(rel: string): boolean {
    const first = normalizeVaultRel(rel).split('/')[0]!.toLowerCase()
    return OWNER_WRITE_AREAS.includes(first)
}
