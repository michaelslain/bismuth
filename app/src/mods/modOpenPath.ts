// app/src/mods/modOpenPath.ts: which paths a mod may ask the app to open. A mod needs no
// permission to open, so only plain vault paths pass; page sentinels (`::term:<id>`, `::chat:`,
// `::export:`), dot folders (`.settings`, `.daemon`, `.mods`) and paths that leave the vault do not.
// Pure, no framework imports.

/** True when every `/` segment is non-empty and does not start with a dot (`.settings`, `./a`, `a//b`). */
export function isPlainPath(path: string): boolean {
    return path.split('/').every(seg => seg !== '' && !seg.startsWith('.'))
}

/** True for a non-empty plain vault-relative path: no `::` or `/` lead, no `\` or NUL, no dot or empty segment. */
export function isModOpenPath(p: unknown): p is string {
    if (typeof p !== 'string' || p === '') return false
    if (p.startsWith('::') || p.startsWith('/')) return false
    if (p.includes('\\') || p.includes('\0')) return false
    return isPlainPath(p)
}
