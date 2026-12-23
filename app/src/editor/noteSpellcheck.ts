// app/src/editor/noteSpellcheck.ts
// A note's own `spellcheck:` frontmatter key, which overrides `editor.spellcheck` for that
// note alone. Pure (no CodeMirror), so it runs under `bun test`.
import {
    parseFrontmatter,
    setFrontmatterKey,
} from '../../../core/src/frontmatter'
import { AppError } from '../../../core/src/error'

/** The note's `spellcheck:` value when it is a boolean, else undefined (key absent, or not
 *  a boolean, which falls back to the vault setting). */
export function noteSpellcheck(doc: string): boolean | undefined {
    const v = parseFrontmatter(doc).data.spellcheck
    return typeof v === 'boolean' ? v : undefined
}

/** Whether spelling is checked in this note: its own key wins over the vault setting. */
export function spellingOn(doc: string, vaultSetting: boolean): boolean {
    return noteSpellcheck(doc) ?? vaultSetting
}

/** The smallest single edit that sets `spellcheck: <value>` in the note's frontmatter
 *  (creating the block when there is none), so a dispatch keeps the caret and undo tidy. Null when
 *  there is nothing to change, or the frontmatter does not parse. */
export function spellcheckKeyChange(
    doc: string,
    value: boolean,
): { from: number; to: number; insert: string } | null {
    let next: string
    try {
        next = setFrontmatterKey(doc, 'spellcheck', value)
    } catch (e) {
        if (e instanceof AppError) return null
        throw e
    }
    if (next === doc) return null
    let start = 0
    const max = Math.min(doc.length, next.length)
    while (start < max && doc[start] === next[start]) start++
    let endOld = doc.length
    let endNew = next.length
    while (
        endOld > start &&
        endNew > start &&
        doc[endOld - 1] === next[endNew - 1]
    ) {
        endOld--
        endNew--
    }
    return { from: start, to: endOld, insert: next.slice(start, endNew) }
}
