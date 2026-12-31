// app/src/editor/titleHeading.ts
// Pure, DOM-free check for a note whose body opens with its own title as a level-one heading
// (`# Groceries` in `Groceries.md`). The editor shows the file-name title above everything, so such
// a note would show the same title twice; noteTitleField.ts leaves one of the two out.
import { drawFenceKind } from '../../../core/src/drawing/drawBlocks'
import { extractFrontmatterBoundary } from './frontmatterUtils'

// The head of the doc is all this needs: frontmatter, blank lines, then one heading line.
export const HEAD_CHARS = 20_000

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

export type FirstHeading = {
    text: string
    /** Where its line starts and ends. */
    from: number
    to: number
    /** Where the body starts: blank lines can stand before the heading. */
    bodyFrom: number
    /** Whether the note has properties, which stand above the heading. */
    underProperties: boolean
    /** Whether ink is drawn on it, or on the text right under it, which is placed from the heading's top. */
    inked: boolean
}

/** The body's first line when it is a level-one ATX heading (`# Title`, an optional closing `#` run
 *  dropped), skipping the frontmatter and blank lines before it; else null. */
export function firstHeading(doc: string): FirstHeading | null {
    const head = doc.slice(0, HEAD_CHARS)
    const fm = extractFrontmatterBoundary(head)
    let start = 0
    if (fm) {
        const close = /^---[ \t]*(?:\r?\n|$)/m.exec(head.slice(fm.to))
        if (!close) return null
        start = fm.to + close.index + close[0].length
    }
    const from = start + (/^(?:[ \t]*\r?\n)+/.exec(head.slice(start))?.[0].length ?? 0)
    const line = head.slice(from).split(/\r?\n/, 1)[0] ?? ''
    const m = /^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)
    return m ? { text: m[1]!, from, to: from + line.length, bodyFrom: start, underProperties: !!fm, inked: inkedBelow(head.slice(from + line.length)) } : null
}

function inkedBelow(rest: string): boolean {
    const lines = rest.split(/\r?\n/).slice(1)
    const isInk = (l: string) => drawFenceKind(/^```(.*)$/.exec(l.trim())?.[1] ?? '') === 'attached'
    let i = 0
    while (i < lines.length && lines[i]!.trim() && !isInk(lines[i]!)) i++
    while (i < lines.length && !lines[i]!.trim()) i++
    return i < lines.length && isInk(lines[i]!)
}

/** Whether the title is drawn above the note, given the heading that repeats it: a note with no properties
 *  opens with that heading instead. */
export const showsTitle = (repeating: FirstHeading | null): boolean => !repeating || repeating.underProperties

/** The body's first heading when it says the same as `title`, ignoring case and spacing. */
export function headingRepeatingTitle(doc: string, title: string): FirstHeading | null {
    const h = firstHeading(doc)
    return h && norm(title) !== '' && norm(h.text) === norm(title) ? h : null
}
