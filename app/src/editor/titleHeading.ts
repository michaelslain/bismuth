// app/src/editor/titleHeading.ts
// Pure, DOM-free check for a note whose body opens with its own title as a level-one heading
// (`# Groceries` in `Groceries.md`). The editor shows the file-name title above the body, so such
// a note would show the same title twice; noteTitleWidget.tsx hides its title while this holds.
import { extractFrontmatterBoundary } from './frontmatterUtils'

// The head of the doc is all this needs: frontmatter, blank lines, then one heading line.
const HEAD_CHARS = 20_000

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** The text of the body's first line when it is a level-one ATX heading (`# Title`, an optional
 *  closing `#` run dropped), skipping the frontmatter and blank lines before it; else null. */
export function firstHeadingText(doc: string): string | null {
    const head = doc.slice(0, HEAD_CHARS)
    const fm = extractFrontmatterBoundary(head)
    let rest = head
    if (fm) {
        const close = /^---[ \t]*(?:\r?\n|$)/m.exec(head.slice(fm.to))
        rest = close ? head.slice(fm.to + close.index + close[0].length) : ''
    }
    const line =
        rest.replace(/^(?:[ \t]*\r?\n)+/, '').split(/\r?\n/, 1)[0] ?? ''
    const m = /^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)
    return m ? m[1] : null
}

/** True when the body's first heading says the same as `title`, ignoring case and spacing. */
export function headingRepeatsTitle(doc: string, title: string): boolean {
    const h = firstHeadingText(doc)
    return h != null && norm(title) !== '' && norm(h) === norm(title)
}
