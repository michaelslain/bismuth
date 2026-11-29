// core/src/bases/basePath.ts
// The on-disk name of a JSON Lines base. Kept free of the base parser so path-only callers (the
// visibility walk, which the daemon imports) need none of it.

export const BASE_EXT = '.base.jsonl'

export function isBasePath(rel: string): boolean {
    return rel.endsWith(BASE_EXT)
}
