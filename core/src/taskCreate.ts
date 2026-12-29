// The write seam for the "+ task" action: resolve a `taskFile` ref (a wikilink, the way the
// docs and settings UI both spell it) against the VAULT, then append a checkbox line to the
// note it names.
//
// Why this exists: `refToPath()` (bases/sourceSpec.ts) turns `[[Anything]]` into `Anything.md`
// AT THE VAULT ROOT and never consults the vault. A base declaring `taskFile: "[[General
// Tasks]]"` whose real note lives at `tasks/general/General Tasks.md` had `+ task` create a
// brand-new `/General Tasks.md` at the root — which then failed the base's own
// `file.inFolder("tasks")` filter, so the task was written, invisible, and unfindable.
import { writeNote, listMarkdown } from './files'
import { holdNote } from './noteWriteLock'
import { readIfThere, readSettled } from './noteEdits'
import { pickByBase } from './linkTarget'
import { createError } from './error'

/**
 * A taskFile ref (`[[Name]]`, `Name`, `folder/Name`, `folder/Name.md`) → the vault-relative
 * path it names. Pure. `noteIds` are vault note ids (relative paths, `.md` stripped), the
 * shape `listMarkdown` produces after stripping.
 *
 * Resolution order: strip `[[`/`]]`; an EXACT match on the ref among `noteIds` wins (with or
 * without a trailing `.md`); then `pickByBase` (linkTarget.ts) — a bare basename resolves the
 * same way a wikilink does everywhere else in the app, settling a duplicate basename
 * deterministically via `preferId`; else `${ref}.md` names a BRAND-NEW note, which is what a
 * wikilink to a nonexistent note means everywhere else in this app.
 */
export function resolveTaskFilePath(
    ref: string,
    noteIds: Iterable<string>,
): string {
    if (typeof ref !== 'string' || ref.trim() === '')
        throw createError('EINVAL', 'taskFile ref is empty')
    const bare = ref.replace(/^\[\[/, '').replace(/\]\]$/, '').trim()
    const withoutExt = bare.endsWith('.md') ? bare.slice(0, -3) : bare
    const ids = [...noteIds]
    if (ids.includes(withoutExt)) return `${withoutExt}.md`
    const byBase = pickByBase(withoutExt, ids)
    if (byBase !== undefined) return `${byBase}.md`
    return `${withoutExt}.md`
}

/**
 * Append `- [ ] <body>` to the note `ref` resolves to under `root`, inserting the separating
 * newline only when the file does not already end in one — so appending to a file that ends
 * mid-line does not join onto it, and appending to a normal file does not leave a blank line
 * behind. Creates the note (and any missing parent directories) when the ref resolves to
 * nothing yet. Returns the vault-relative path actually written. A note `refused` says the
 * caller may not change answers 403; it is asked again, with the note's text, once the note is held.
 */
export async function appendTaskLine(
    root: string,
    ref: string,
    body: string,
    refused?: (rel: string, read?: string) => Promise<boolean>,
): Promise<string> {
    const noteIds = (await listMarkdown(root)).map(rel =>
        rel.endsWith('.md') ? rel.slice(0, -3) : rel,
    )
    const path = resolveTaskFilePath(ref, noteIds)
    const refuse = async (read?: string) => {
        if (await refused?.(path, read)) throw createError('EINVAL', 'forbidden', 403)
    }
    await refuse()
    // Read and written under the note's hold, so a jot appended meanwhile is kept.
    await holdNote(root, path, async () => {
        // it may have been hidden while this waited for the note
        const [text] = await readSettled(
            async () => [(await readIfThere(root, path)) ?? ''],
            ([read]) => refuse(read),
        )
        const sep = text.length === 0 || text.endsWith('\n') ? '' : '\n'
        await writeNote(root, path, `${text}${sep}- [ ] ${body}\n`)
    })
    return path
}
