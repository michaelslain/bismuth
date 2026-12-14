// core/src/winSegment.ts
// The one Windows path-segment rule every deny and write-gate comparison shares. A leaf: no imports.

/** One path segment as Windows resolves it: a `:stream` suffix (`secret.md::$DATA`,
 *  `dir::$INDEX_ALLOCATION`) names the same file, and trailing dots and spaces are dropped. `.` and
 *  `..` stay as they are. */
export function winSegment(s: string): string {
    if (s === '.' || s === '..') return s
    return s.replace(/:.*$/, '').replace(/[. ]+$/, '')
}
