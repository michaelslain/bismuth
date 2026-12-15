// app/src/editor/livePreview/footnotes.ts
// Markdown footnotes in the live preview. A reference `[^1]` draws as its label in small raised
// type; hovering it shows the note's text in the app's tooltip. A definition line `[^1]: text`
// (web clips put them at the end of the note) draws as a muted line led by the same small label.
// Either shows its raw source while the caret touches it, like every other inline token.
import { Decoration } from '@codemirror/view'
import type { Range, Text } from '@codemirror/state'
import { hide } from '../inlineEmphasis'
import { INLINE_CODE_RE } from './patterns'

/** `[^label]` not followed by `:` (that is a definition). Labels hold no spaces or brackets. */
const REF_RE = /\[\^([^\]\s^]+)\](?!:)/g
/** A definition line: `[^label]:` at the start, then the note text. */
const DEF_RE = /^\[\^([^\]\s^]+)\]:[ \t]?(.*)$/

const refLabel = (note: string) =>
    Decoration.mark({
        class: 'cm-footnote-ref',
        attributes: note
            ? { 'data-tooltip': note, 'data-tooltip-wrap': '' }
            : {},
    })
const defLabel = Decoration.mark({ class: 'cm-footnote-label' })
const defLine = Decoration.line({ class: 'cm-footnote-def' })

/** The longest note a tooltip shows; a longer one ends in an ellipsis. */
const MAX_TIP = 400

/** A note's markdown as the plain text a tooltip shows: links read as their text, emphasis and
 *  code marks and backslash escapes go. */
export function plainNote(md: string): string {
    const text = md
        .replace(/!?\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1')
        .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
        .replace(/(\*\*|__|\*|_|`|~~|==)(?=\S)([\s\S]*?\S)\1/g, '$2')
        .replace(/\\([\\`*_{}[\]()#+\-.!|~=<>])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
    return text.length > MAX_TIP ? `${text.slice(0, MAX_TIP).trimEnd()}…` : text
}

/** Every footnote definition in a note's text: label → its note text. The first definition of a
 *  label wins, as in CommonMark. `isCode` names the lines (1-based) that are code or frontmatter. */
export function collectFootnotes(
    doc: Text,
    isCode: (line: number) => boolean,
): Map<string, string> {
    const out = new Map<string, string>()
    for (let n = 1; n <= doc.lines; n++) {
        const text = doc.line(n).text
        if (!text.startsWith('[^') || isCode(n)) continue
        const m = DEF_RE.exec(text)
        if (m && !out.has(m[1])) out.set(m[1], plainNote(m[2]))
    }
    return out
}

/** Decorate a definition line. Returns true when the line is one, so the caller knows. */
export function pushFootnoteDef(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    onCursor: boolean,
): boolean {
    const m = DEF_RE.exec(text)
    if (!m) return false
    deco.push(defLine.range(lineFrom))
    if (onCursor) return true
    // `[^` hidden, the label shown, `]:` and the space after it hidden.
    const labelFrom = lineFrom + 2
    const labelTo = labelFrom + m[1].length
    const markerEnd = lineFrom + text.length - m[2].length
    deco.push(hide.range(lineFrom, labelFrom))
    deco.push(defLabel.range(labelFrom, labelTo))
    deco.push(hide.range(labelTo, markerEnd))
    return true
}

/** Decorate each `[^label]` reference on a prose line, skipping any inside inline code. */
export function pushFootnoteRefs(
    deco: Range<Decoration>[],
    text: string,
    lineFrom: number,
    notes: Map<string, string>,
    revealsRange: (from: number, to: number) => boolean,
) {
    if (text.indexOf('[^') === -1) return
    const code: [number, number][] = []
    for (const m of text.matchAll(INLINE_CODE_RE))
        code.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
    for (const m of text.matchAll(REF_RE)) {
        const at = m.index ?? 0
        const end = at + m[0].length
        if (code.some(([a, b]) => at < b && end > a)) continue
        const from = lineFrom + at
        const to = lineFrom + end
        if (revealsRange(from, to)) continue
        deco.push(hide.range(from, from + 2))
        deco.push(refLabel(notes.get(m[1]) ?? '').range(from + 2, to - 1))
        deco.push(hide.range(to - 1, to))
    }
}
