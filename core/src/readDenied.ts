// core/src/readDenied.ts
// The read-side deny check the file routes share. A path is checked as it is named and as it really
// resolves, so a symlink to a hidden file reads as hidden. On Windows a name has spellings no string
// comparison can expand (`PRIVAT~1` is the 8.3 short name of `Private`), and a short name that resolves
// to nothing is refused outright.
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { foldCase } from './diskNames'
import { resolveInVault } from './files'
import { ownPlace } from './ownName'
import { toPosix } from './posixPath'
import { isDeniedPath, isNoteEntry, isWorktreeEntry, leadsTo, type DenyEntry } from './visibility'
import { normalizeVaultRel } from './writeGate'

/** A segment in 8.3 short-name form (`PRIVAT~1`), which Windows expands to a long name. */
export function hasShortName(rel: string): boolean {
    return rel.split(/[\\/]/).some(seg => /~\d/.test(seg))
}

/** Is `rel` hidden from a read? `realRel` gives the vault-relative path `rel` really opens once the
 *  file system resolves it (null when it cannot be resolved or leaves the vault). */
export function readDeniedPath(
    denied: DenyEntry[],
    rel: string,
    realRel: (rel: string) => string | null,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (isDeniedPath(denied, rel, platform)) return true
    const real = realRel(rel)
    if (real === null) return platform === 'win32' && hasShortName(rel)
    return isDeniedPath(denied, real, platform)
}

/** Is a denied vault file inside folder `rel`? Case and Unicode form are ignored on every disk: the
 *  safe side. */
function holdsDenied(denied: DenyEntry[], rel: string): boolean {
    const folder = `${foldCase(rel)}/`
    return denied.some(d => (isNoteEntry(d) || isWorktreeEntry(d)) && foldCase(d.rel).startsWith(folder))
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

/** The real place of `path`, for a file with several names by the one asked for. `.native` returns Windows long names, so
 *  an 8.3 spelling (`PRIVAT~1`) resolves to its own. */
const realpath = (path: string): string => ownPlace(path, (process.platform === 'win32' ? realpathSync.native : realpathSync)(path))

/** More than any system follows in one name. */
const MAX_LINKS = 64

function isLink(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink()
    } catch {
        return false
    }
}

/** The vault-relative path `rel` really writes to once symlinks resolve: the realpath of its
 *  nearest existing ancestor, with the rest of `rel` appended. A link to nothing is followed too:
 *  a write there makes the file it names. Null when that lands outside the vault or nothing on
 *  the way can be resolved. */
export function vaultRealRel(vault: string, rel: string): string | null {
    try {
        const root = realpath(vault)
        let probe = resolveInVault(vault, rel)
        const tail: string[] = []
        let links = 0
        for (;;) {
            let real: string
            try {
                real = realpath(probe)
            } catch {
                if (isLink(probe)) {
                    // `..` in a link goes up from where the names before it lead
                    const to = leadsTo(probe)
                    if (to === probe || ++links > MAX_LINKS) return null
                    probe = to
                    continue
                }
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

/** {@link readDeniedPath} for a file in `vault`, and for one a link leads out of it. */
export function readDeniedIn(vault: string, denied: DenyEntry[], rel: string): boolean {
    const real = vaultRealRel(vault, rel)
    if (readDeniedPath(denied, rel, () => real)) return true
    if (denied.length === 0 || real !== null) return false
    // It leads outside the vault, where a hidden folder may be a link too: its entries name that place.
    try {
        return isDeniedPath(denied, realpath(resolveInVault(vault, rel)))
    } catch {
        return false
    }
}
