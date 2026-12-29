// Which files hold ink, and which of a file's strokes are handwriting. Pure: search.ts loads this on
// the iPad too.
import { inkSidecarFor, isEpubPath, isImagePath, isPdfPath } from '../fileKinds'
import type { Stroke } from './model'

const DRAW = '.draw'
export const isDrawPath = (path: string): boolean => path.toLowerCase().endsWith(DRAW)

/** The strokes that can be words: a highlighter marks what is already there. */
export const penStrokes = (strokes: readonly Stroke[]): Stroke[] => strokes.filter(s => s.t !== 'hl')

/** The file a `.draw` is read as part of: `x.pdf.draw` holds the ink on `x.pdf`; any other drawing is its
 *  own document. Null when `path` is no drawing, or the ink of an epub. */
export function inkDocumentOf(path: string): string | null {
    if (!isDrawPath(path)) return null
    const under = path.slice(0, -DRAW.length)
    if (isEpubPath(under)) return null
    return isPdfPath(under) || isImagePath(under) ? under : path
}

/** The `.draw` that holds a document's ink, null for a note, whose ink is in its own text. */
export function inkFileOf(doc: string): string | null {
    if (isDrawPath(doc)) return doc
    return isPdfPath(doc) || isImagePath(doc) ? inkSidecarFor(doc) : null
}

/** A document whose pages, not lines, say where ink stands. */
export const isInkedByPage = (doc: string): boolean => inkFileOf(doc) !== null
