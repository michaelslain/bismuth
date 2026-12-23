// A file a command names must exist and be visible to the caller: a hidden file, or a hidden
// companion or sidecar of it, reads exactly like a missing one.
import { createError } from '../../core/src/error'
import { fileExists } from '../../core/src/files'
import { companionPathFor } from '../../core/src/fileKinds'
import { isDeniedPath } from '../../core/src/visibilityFilter'
import type { DenyEntry } from '../../core/src/visibility'

/** Throws ENOENT for `verb`. `also` names further paths the command touches. */
export function requireVisibleFile(
    vault: string,
    entries: DenyEntry[],
    file: string,
    verb: string,
    also: string[] = [],
): void {
    if (!fileExists(vault, file) || [file, companionPathFor(file), ...also].some(p => isDeniedPath(entries, p)))
        throw createError('ENOENT', `${verb}: no such file: ${file}`)
}
