/** A vault-relative path in its one in-app form: `/`-separated on every OS. Bun's `Glob.scan`,
 *  `path.relative` and `fs.watch` report `\` on Windows; everything above the file system (keys,
 *  ids, link targets, deny-list entries) is `/`. Convert once, where the path leaves the file
 *  system. Off Windows the string is returned untouched: there `\` is a legal file-name
 *  character, not a separator. `platform` is a parameter so a test proves the Windows branch on
 *  any machine. */
export function toPosix(p: string, platform: NodeJS.Platform = process.platform): string {
    return platform === 'win32' ? p.replace(/\\/g, '/') : p
}

/** Do two absolute paths name the same place? Windows treats `\` and `/` alike and ignores case,
 *  so there they compare that way; elsewhere the comparison is exact. */
export function samePathText(
    a: string,
    b: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (platform !== 'win32') return a === b
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    return norm(a) === norm(b)
}

/** Is `child` the directory `parent` or somewhere under it? Segment-aligned (`/a/bc` is not under
 *  `/a/b`). On Windows both separators and any case count as the same path. */
export function isUnderPath(
    child: string,
    parent: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (platform !== 'win32') return child === parent || child.startsWith(parent + '/')
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const c = norm(child)
    const p = norm(parent)
    return c === p || c.startsWith(p + '/')
}
