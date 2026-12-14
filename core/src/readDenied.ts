// core/src/readDenied.ts
// The read-side deny check the file routes share. On Windows a name has spellings no string
// comparison can expand (`PRIVAT~1` is the 8.3 short name of `Private`), so there the path is also
// checked as it really resolves, and a short name that resolves to nothing is refused outright.
import { isDeniedPath, type DenyEntry } from './visibility'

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
