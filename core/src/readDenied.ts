// core/src/readDenied.ts
// The read-side deny check the file routes share. On Windows a name has spellings no string
// comparison can expand (`PRIVAT~1` is the 8.3 short name of `Private`), so there the path is also
// checked as it really resolves, and a short name that resolves to nothing is refused outright.
import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { resolveInVault } from './files'
import { toPosix } from './posixPath'
import { isDeniedPath, isNoteEntry, type DenyEntry } from './visibility'
import { normalizeVaultRel } from './writeGate'

/** A segment in 8.3 short-name form (`PRIVAT~1`), which Windows expands to a long name. */
export function hasShortName(rel: string): boolean {
    return rel.split(/[\\/]/).some(seg => /~\d/.test(seg))
}

/** Is `rel` hidden from a read? `realRel` gives the vault-relative path `rel` really opens once the
 *  file system resolves it (null when it cannot be resolved or leaves the vault). Off Windows this
 *  is `isDeniedPath` alone, so macOS and Linux decisions are unchanged. */
export function readDeniedPath(
    denied: DenyEntry[],
    rel: string,
    realRel: (rel: string) => string | null,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (isDeniedPath(denied, rel, platform)) return true
    if (platform !== 'win32') return false
    const real = realRel(rel)
    if (real === null) return hasShortName(rel)
    return isDeniedPath(denied, real, platform)
}

/** Is a denied vault file inside folder `rel`? Case and Unicode form are ignored on every disk: the
 *  safe side. */
function holdsDenied(denied: DenyEntry[], rel: string): boolean {
    const fold = (p: string) => p.normalize('NFC').toLowerCase()
    const folder = `${fold(rel)}/`
    return denied.some(d => isNoteEntry(d) && fold(d.rel).startsWith(folder))
}

/** Whether a write to `rel` would change a file hidden from the caller, or a folder that holds one, as
 *  the path is given or as it resolves through symlinks. On Windows an 8.3 short name that does not resolve is refused. */
export function writeDeniedPath(
    denied: DenyEntry[],
    rel: string,
    realRel: (rel: string) => string | null,
    platform: NodeJS.Platform = process.platform,
): boolean {
    const given = normalizeVaultRel(rel, platform)
    if (isDeniedPath(denied, given, platform) || holdsDenied(denied, given)) return true
    const real = realRel(rel)
    if (real === null) return platform === 'win32' && hasShortName(rel)
    return isDeniedPath(denied, real, platform) || holdsDenied(denied, real)
}

/** The vault-relative path `rel` really writes to once symlinks resolve: the realpath of its
 *  nearest existing ancestor, with the rest of `rel` appended. Null when that lands outside
 *  the vault or nothing on the way can be resolved. */
export function vaultRealRel(vault: string, rel: string): string | null {
    try {
        // `.native` returns Windows long names, so an 8.3 spelling (`PRIVAT~1`) resolves to its own
        const realpath = process.platform === 'win32' ? realpathSync.native : realpathSync
        const root = realpath(vault)
        let probe = resolveInVault(vault, rel)
        const tail: string[] = []
        for (;;) {
            let real: string
            try {
                real = realpath(probe)
            } catch {
                const parent = dirname(probe)
                if (parent === probe) return null
                tail.unshift(basename(probe))
                probe = parent
                continue
            }
            const out = relative(root, join(real, ...tail))
            return out === '..' || out.startsWith(`..${sep}`) || isAbsolute(out) ? null : toPosix(out)
        }
    } catch {
        return null
    }
}

/** {@link readDeniedPath} for a file in `vault`, checked on every platform as it is named and as it
 *  resolves, so a symlink to a hidden file reads as hidden. */
export function readDeniedIn(vault: string, denied: DenyEntry[], rel: string): boolean {
    if (readDeniedPath(denied, rel, r => vaultRealRel(vault, r))) return true
    if (denied.length === 0) return false
    const real = vaultRealRel(vault, rel)
    if (real !== null) return isDeniedPath(denied, real)
    // It leads outside the vault, where a hidden folder may be a link too: its entries name that place.
    try {
        const realpath = process.platform === 'win32' ? realpathSync.native : realpathSync
        return isDeniedPath(denied, realpath(resolveInVault(vault, rel)))
    } catch {
        return false
    }
}
