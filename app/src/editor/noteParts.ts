// app/src/editor/noteParts.ts
//
// Where a whole note (`![[Name]]`) goes in the text of another one: over, under or beside a part of
// it. Pure: a document and a position in, changes out.
import { Text } from '@codemirror/state'
import { addColumn, codeBlocks, firstLine, partAt, putInColumn, type Edit, type Range } from './columnsEdit'
import { columnsIn, type ColumnsSpan } from './columnsDoc'

export type NoteSide = 'above' | 'below' | 'beside'

/** The part of the note at `pos` that a note is put next to: the whole columns block it is in, else
 *  its heading section, paragraph, list, table or embed. Null on a blank line. */
export const partFor = (doc: Text, pos: number, inColumn = false): ColumnsSpan | (Range & { columns?: undefined }) | null =>
    columnsIn(doc).find(s => pos >= s.from && pos <= s.to) ?? partAt(doc, pos, inColumn)

/** Write `![[link]]` next to the part at `pos`. On a blank line it takes that line. The caret ends
 *  between the brackets, where a name is picked when `link` is empty. `inColumn` says `doc` is a side
 *  by side column's text, which has no properties. */
export function addNote(doc: Text, pos: number, link: string, side: NoteSide, inColumn = false): Edit {
    const embed = `![[${link}]]`
    const inside = 3 + link.length
    const part = partFor(doc, pos, inColumn)

    if (side === 'beside' && part) {
        if (part.columns) return columnWith(part, part.columns.length, link)
        const { changes, caret } = putInColumn(doc, part, 'left')
        const { from, to, insert } = changes as { from: number; to: number; insert: string }
        const at = caret - from
        const block = insert.slice(0, at) + embed + insert.slice(at)
        // code that shows columns of its own can end the new block early: then the note goes under it
        const spans = columnsIn(doc.replace(from, to, Text.of(block.split('\n'))))
        const made = spans.find(s => s.to > from && s.from < from + block.length)
        if (spans.length > columnsIn(doc).length && made?.columns.length === 2 && made.columns[1]!.text === embed)
            return { changes: { from, to, insert: block }, caret: caret + inside }
    }

    // the line the embed is written before; one past the last line at the note's end
    const first = firstLine(doc, inColumn)
    const here = doc.lineAt(pos).number
    let line = part
        ? side === 'above'
            ? doc.lineAt(part.from).number
            : doc.lineAt(part.to).number + 1
        : Math.max(here, first)
    // never into code: under the block it would cut, or over one with no closing line, whose code runs on
    for (const { first: a, last: b, open } of codeBlocks(doc)) if (line > a && (open || line <= b)) line = open ? a : b + 1
    // a line that would cut a list item off its own code block gives way to the one over it
    for (; line > first; line--) {
        const edit = embedAt(doc, line, embed)
        if (keepsCode(doc, edit)) return { changes: edit, caret: edit.from + edit.insert.indexOf(embed) + inside }
    }
    const edit = embedAt(doc, line, embed)
    return { changes: edit, caret: edit.from + edit.insert.indexOf(embed) + inside }
}

type Insert = { from: number; insert: string }

/** `embed` as a part of its own before line `line`, or at the end when that is one past the last. */
function embedAt(doc: Text, line: number, embed: string): Insert {
    if (line > doc.lines) return { from: doc.length, insert: `${doc.line(doc.lines).text.trim() ? '\n\n' : ''}${embed}\n` }
    const { from, text } = doc.line(line)
    const above = line > 1 && doc.line(line - 1).text.trim() ? '\n' : ''
    // a line is left under it: a blank one before more text, or the note's last, where typing goes on
    const below = text.trim() ? '\n\n' : line === doc.lines || doc.line(line + 1).text.trim() ? '\n' : ''
    return { from, insert: above + embed + below }
}

/** Whether every line of code is still code after `edit`, and no other line became code. */
function keepsCode(doc: Text, { from, insert }: Insert): boolean {
    const code = (d: Text, place: (at: number) => number) =>
        codeBlocks(d).flatMap(b => {
            const at: number[] = []
            for (let n = b.first; n <= b.last; n++) if (d.line(n).text.trim()) at.push(place(d.line(n).from))
            return at
        })
    const next = doc.replace(from, from, Text.of(insert.split('\n')))
    return code(doc, at => (at < from ? at : at + insert.length)).join() === code(next, at => at).join()
}

/** Write `![[link]]` in a new column of `span` before column `at`. */
export function columnWith(span: ColumnsSpan, at: number, link: string): Edit {
    const [opener, column] = addColumn(span, at) as [
        { from: number; to: number; insert: string },
        { from: number; insert: string },
    ]
    const top = '<!-- column -->\n\n'
    const wider = opener.insert.length - (opener.to - opener.from)
    return {
        changes: [opener, { from: column.from, insert: `${top}![[${link}]]\n\n` }],
        caret: column.from + wider + top.length + 3 + link.length,
    }
}
