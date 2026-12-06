import type { Extension } from '@codemirror/state'
import { embedBlock } from '../editor/embedBlock'

/** An epub section's figures (`![alt](epub:<entry>)`) drawn inline like a note's images, `src`
 *  giving each target's URL. A figure shows until the reader clicks into the section, including
 *  one on line 1, where a fresh editor's caret rests (a cover section is that one line). */
const epubFigures = (src: (target: string) => string): Extension => embedBlock(() => [], src, { revealOnFocus: true })

export default epubFigures
