// app/src/combineNotes.ts
// One new note that holds several others whole, from a selection in the file tree.
import { dirOf, linkTargetFor } from '../../core/src/linkTarget'
import { writeColumns } from '../../core/src/noteColumns'
import { isMarkdown, noteNameFromPath } from './dnd/noteRef'

/** More columns than this leave each too narrow to read. */
export const MOST_COLUMNS = 4

/** The notes among `paths`, in the order they were picked, without the hidden system files. */
export const combinable = (paths: Iterable<string>): string[] =>
    [...paths].filter(p => isMarkdown(p) && !p.split('/').some(s => s.startsWith('.')))

/** What the new note is called, where it goes (beside the first of `paths`) and what it holds. The
 *  notes themselves stay as they are. `noteIds` are the vault's note paths without `.md`. */
export function combineNotes(
    paths: string[],
    noteIds: Iterable<string>,
    beside: boolean,
): { dir: string; name: string; text: string } {
    const ids = [...noteIds]
    const names = paths.map(noteNameFromPath)
    const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names
    const title = `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
    const embeds = paths.map(p => `![[${linkTargetFor(p.replace(/\.md$/i, ''), ids)}]]`)
    return {
        dir: dirOf(paths[0]!),
        name: `${title.slice(0, 80).trim()}.md`,
        text: `${beside ? writeColumns(embeds) : embeds.join('\n\n')}\n`,
    }
}
