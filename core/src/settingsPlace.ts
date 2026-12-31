// core/src/settingsPlace.ts
// Whether a path of a vault opens a settings file, of this vault or of another. An AI session is not given the text of one,
// which may hold a key: it reads the settings with `bismuth settings get` (settingsSecrets.ts).
import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SETTINGS_SHAPES } from '@bismuth/memory'
import { foldCase } from './diskNames'
import { leadsTo } from './visibility'
import { normalizeVaultRel } from './writeGate'

/** The `.settings` of any vault, or a file in the folder an older Bismuth kept there. */
const isNamedSettings = (path: string): boolean => foldCase(path).split(/[\\/]/).slice(-2).includes('.settings')

const placeOf = (path: string) => statSync(path, { bigint: true, throwIfNoEntry: false })

/** Links and second names on the disk followed. What cannot be looked at is no settings file by its place. */
export function opensSettings(vault: string, path: string): boolean {
    const rel = normalizeVaultRel(path)
    if (isNamedSettings(rel) || SETTINGS_SHAPES.includes(foldCase(rel))) return true
    try {
        const at = resolve(vault, rel)
        if (isNamedSettings(leadsTo(at))) return true
        const here = placeOf(at)
        if (!here?.isFile()) return false
        return SETTINGS_SHAPES.some(shape => {
            const own = placeOf(join(vault, shape))
            return own?.dev === here.dev && own.ino === here.ino
        })
    } catch {
        return false
    }
}

/** `hits` of a search as an AI session is given them: without the settings file, which is a note of the vault where
 *  `.settings` is a link to one. */
export const withoutSettings = <T>(vault: string, hits: T[], pathOf: (hit: T) => string): T[] => hits.filter(h => !opensSettings(vault, pathOf(h)))
