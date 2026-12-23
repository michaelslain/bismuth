import { readFileSync } from 'node:fs'

/** One parsed value per non-empty line. */
export const readJsonl = <T,>(path: string): T[] =>
    readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l) as T)
