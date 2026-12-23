// core/src/replace.ts
// Vault-wide find-and-replace. replaceInText is pure; replaceInVault applies it
// across files and writes the changed ones. The caller (server) takes a git
// backup BEFORE invoking replaceInVault so bulk edits are recoverable.
import { buildMatcher, type SearchOpts } from './search'
import { getFileAccess } from './fileAccess'
import { holdNote } from './noteWriteLock'

export interface ReplaceResult {
    /** Total number of individual matches replaced across all files. */
    replaced: number
    /** Vault-relative paths of the files that were changed. */
    files: string[]
}

/** Replace every match of `query` with `replacement` in `text`. Counts matches.
 *  In regex mode, `replacement` may use `$1`/`$&` capture references. */
export function replaceInText(
    text: string,
    query: string,
    replacement: string,
    opts: SearchOpts,
): { text: string; count: number } {
    if (!query) return { text, count: 0 }
    const re = buildMatcher(query, opts)
    let count = 0
    const out = text.replace(re, (...args) => {
        count++
        // For literal (non-regex) queries, treat replacement as a literal string so
        // `$` in the replacement isn't interpreted as a capture reference.
        if (!opts.regex) return replacement
        // Re-run the standard replacement substitution for the single match.
        const matched = args[0] as string
        return matched.replace(re, replacement)
    })
    return { text: out, count }
}

/** Extra, optional controls over a `replaceInVault` call. */
export interface ReplaceVaultOptions {
    /** A note this returns true for is never read, rewritten or reported — in vault scope AND in a
     *  single-path scope. The CLI passes `isDeniedPath` for an agent so a restricted note's bytes
     *  stay untouched and its path never appears in `files`. Absent = every note is eligible. */
    skip?: (rel: string) => boolean
    /** Gets the files about to change before any is written; a throw changes nothing. Only the
     *  files it saw are written. */
    beforeWrite?: (files: string[]) => Promise<void>
}

/** Apply replaceInText across the vault (scope "vault") or a single note (scope = path).
 *  Writes only files whose content changed; returns the change summary. */
export async function replaceInVault(
    root: string,
    query: string,
    replacement: string,
    opts: SearchOpts,
    scope: string,
    extra?: ReplaceVaultOptions,
): Promise<ReplaceResult> {
    const { listMarkdown, readNote, writeNote } = await getFileAccess()
    const all = scope === 'vault' ? await listMarkdown(root) : [scope]
    let paths = all.filter(p => !extra?.skip?.(p))
    if (extra?.beforeWrite) {
        const due: string[] = []
        for (const p of paths) {
            const before = await readNote(root, p)
            const found = replaceInText(before, query, replacement, opts)
            if (found.count > 0 && found.text !== before) due.push(p)
        }
        await extra.beforeWrite(due)
        paths = due
    }
    let replaced = 0
    const files: string[] = []
    for (const p of paths) {
        // Each note is read and written under its own hold, so a jot appended meanwhile is kept.
        const count = await holdNote(root, p, async () => {
            const before = await readNote(root, p)
            const found = replaceInText(before, query, replacement, opts)
            if (found.count === 0 || found.text === before) return 0
            await writeNote(root, p, found.text)
            return found.count
        })
        if (count > 0) {
            replaced += count
            files.push(p)
        }
    }
    return { replaced, files }
}
