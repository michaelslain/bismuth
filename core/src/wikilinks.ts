import { blankCode } from './noteFences'
import { splitWikilinkInner } from './wikilinkParts'

/** Regex pattern to match wikilinks: [[target]], [[target|display]], [[target#anchor]].
 *  The negative lookbehind `(?<!!)` skips EMBEDS (`![[target]]`): an embed is a
 *  render-only directive (image/PDF/audio/video/note transclusion), not a graph
 *  relationship, so it must not produce a link edge. Plain `[[link]]` is unaffected
 *  (only a `!` immediately before `[[` is excluded). */
const WIKILINK_REGEX = /(?<!!)\[\[([^\]]+?)\]\]/g

/**
 * Blank out fenced (``` / ~~~) and inline (`) code so that tags and wikilinks inside code don't
 * pollute the graph or the change fingerprint. Code becomes spaces with its newlines kept, so
 * character offsets and line context (a tag's `(?:^|\s)` boundary) hold for the prose around it.
 * A fence behind a list's or a quote's mark is code too, as the editor draws it (noteFences.ts).
 */
export const stripCode = blankCode

export function extractWikilinks(md: string): string[] {
    // Fast path: no "[[" anywhere means no wikilinks, so skip the code-strip and the
    // matchAll scan entirely (~45% of notes have no wikilinks).
    if (md.indexOf('[[') === -1) return []
    const masked = stripCode(md)
    const targets = new Set<string>()
    for (const match of masked.matchAll(WIKILINK_REGEX)) {
        const raw = match[1]
        // The target alone: no alias (`|` or a table's `\|`), no `#anchor`
        const { target } = splitWikilinkInner(raw)
        if (target) targets.add(target)
    }
    return [...targets]
}
