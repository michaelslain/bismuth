// The theme a file has of its own. A file that holds properties (a note, a base; an image, PDF or epub in
// its companion note) has it there, under `theme`, as it has its `icon`. The other kinds (a sheet, a
// drawing, a code file) hold none, so theirs is in `.settings`' `fileThemes`, a map of vault path to name.
import { isBasePath } from './bases/basePath'
import { propertyNoteFor } from './fileKinds'
import { THEME_NAME_RE } from './theme/customTheme'

/** Vault-relative path -> the name of a built-in or custom theme. */
export type FileThemes = Readonly<Record<string, string>>

/** Whether the theme of the file at `path` is a property of it, not an entry of the settings. */
export const hasThemeProperty = (path: string): boolean => isBasePath(path) || propertyNoteFor(path) !== null

/** The theme named in a file's properties. A value that can be no theme's name is not one. */
export const themeProperty = (data: Record<string, unknown>): string | null =>
    typeof data.theme === 'string' && THEME_NAME_RE.test(data.theme) ? data.theme : null

const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`)

/** The entries of `themes` that a move of the file or folder `from` to `to` renames, old path and new. */
export const movedThemePaths = (themes: FileThemes, from: string, to: string): [string, string][] =>
    from === to ? [] : Object.keys(themes).filter(path => under(path, from)).map(path => [path, to + path.slice(from.length)])

/** What that move changes in `themes`: each entry that goes away (undefined) and each that is new, or null
 *  when it takes none along. An entry already at the new path stays when nothing arrives over it: a move
 *  back finds the theme the file had there. */
export function movedFileThemes(themes: FileThemes, from: string, to: string): Record<string, string | undefined> | null {
    const moved = movedThemePaths(themes, from, to)
    if (!moved.length) return null
    return { ...Object.fromEntries(moved.map(([path]) => [path, undefined])), ...Object.fromEntries(moved.map(([path, next]) => [next, themes[path]])) }
}
