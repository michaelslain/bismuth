// core/src/pageWidth.ts
// A note's own `page-width:` property: `wide`, `full` (the whole pane) or a number of pixels. Pure:
// the editor sets the width it returns, and `bismuth note check` names a value it cannot read.
import { parseFrontmatter } from './frontmatter'

const MIN_WIDTH = 320
/** Room for three columns of tables and gauges. */
const NAMED: Record<string, string> = { wide: '1080px', full: '100%' }

/** The column width a note asks for as a CSS length, or null for the ordinary one. */
export function pageWidthOf(doc: string): string | null {
    const v = parseFrontmatter(doc).data['page-width']
    if (typeof v === 'string' && Object.hasOwn(NAMED, v.trim())) return NAMED[v.trim()]!
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim().replace(/px$/, '') || NaN) : NaN
    return Number.isFinite(n) && n > 0 ? `${Math.max(MIN_WIDTH, n)}px` : null
}
