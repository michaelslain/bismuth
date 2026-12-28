// core/src/writeGate.ts
// Which vault paths only the owner may write through `PUT /file`. The owner-only routes already
// guard these areas (`/daemon/*` writes crons and processes, `/mods/*` switches and runs mods,
// `.settings` holds the visibility rules), so a write straight to the file must not reach them
// from an agent channel either. Pure: no fs, no framework.
import { posix } from 'node:path'
import { foldCase } from './diskNames'
import { winSegment } from './winSegment'

/** The top-level vault entries an agent channel may never write through the file route. */
const OWNER_WRITE_AREAS: readonly string[] = ['.settings', '.daemon', '.mods']

/** `rel` as one vault-relative spelling: backslashes become slashes, `.` and `..` collapse, and a
 *  leading `/` or `./` drops. A path that climbs out of the vault keeps its leading `..`. On Windows
 *  a `\\?\` prefix and a drive letter drop too, and each segment loses what Windows ignores
 *  (`.settings::$DATA`, `.settings.` and `.settings ` all open `.settings`). `platform` is
 *  injectable; the other platforms' answers are unchanged. */
export function normalizeVaultRel(rel: string, platform: NodeJS.Platform = process.platform): string {
    let p = rel.replace(/\\/g, '/')
    if (platform === 'win32') {
        p = p.replace(/^\/\/[?.]\//, '').replace(/^[a-zA-Z]:/, '')
    }
    p = posix.normalize(p)
    // `..` resolves first, as `path.win32.resolve` does; then each segment loses what Windows
    // ignores, and one left empty (`...`, ` `, `:x`) drops
    if (platform === 'win32') p = p.split('/').map(winSegment).filter(s => s !== '').join('/')
    const n = p.replace(/^\/+/, '')
    return n === '.' ? '' : n.replace(/^\.\//, '')
}

/** Whether `rel` sits in an area only the owner may write. Compared without case, because a
 *  case-insensitive volume (the macOS default) opens `.Settings` and `.ſettings` as `.settings`. */
export function isOwnerWriteArea(rel: string, platform: NodeJS.Platform = process.platform): boolean {
    const first = foldCase(normalizeVaultRel(rel, platform).split('/')[0]!)
    return OWNER_WRITE_AREAS.includes(first)
}
