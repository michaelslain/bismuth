// app/src/mods/modsChanged.ts: whether a server change can alter which mods are on or what they hold.
import { MOD_DIR } from '../../../core/src/mods/types'

/** Empty `paths` means "unknown, assume anything changed" (serverVersion.ts), so it counts. */
export function touchesMods(paths: readonly string[]): boolean {
    return paths.length === 0 || paths.some(p => p === '.settings' || p.startsWith(`${MOD_DIR}/`))
}
