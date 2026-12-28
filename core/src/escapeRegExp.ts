/** `s` with every RegExp metacharacter escaped, so a pattern matches it literally. */
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
