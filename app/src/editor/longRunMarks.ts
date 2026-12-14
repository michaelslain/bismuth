// app/src/editor/longRunMarks.ts — the in-cell editor's half of ui/table/typeTable.ts's
// `breakLongRuns` and `breakCode`: marks every run too long to keep whole, and every code token the
// rendered face may break at its joints, so an open cell wraps by the rule its
// rendered face does (global.css's "Markdown tables") and opening it does not re-fit its column.
import { EditorState, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { codeBreaks } from '../ui/table/codeBreaks'
import { longRuns } from '../ui/table/longRuns'

const CODE = /`[^`]+`/g

/** The document ranges of the runs that may break anywhere. Pure. */
export function longRunRanges(doc: Text): { from: number; to: number }[] {
    const ranges: { from: number; to: number }[] = []
    for (let n = 1; n <= doc.lines; n++) {
        const line = doc.line(n)
        const add = (from: number, to: number) => {
            const last = ranges[ranges.length - 1]
            if (last && from < last.to) last.to = Math.max(last.to, to)
            else ranges.push({ from, to })
        }
        const found = Array.from(line.text.matchAll(CODE))
            .filter(m => codeBreaks(m[0].slice(1, -1)).length > 1)
            .map(m => ({ from: m.index, to: m.index + m[0].length }))
        let at = 0
        for (const piece of longRuns(line.text)) {
            if (piece.long) found.push({ from: at, to: at + piece.text.length })
            at += piece.text.length
        }
        found.sort((a, b) => a.from - b.from)
        for (const r of found) add(line.from + r.from, line.from + r.to)
    }
    return ranges
}

const mark = Decoration.mark({ class: 'bismuth-long-run' })

const marks = (state: EditorState) =>
    Decoration.set(
        longRunRanges(state.doc).map(r => mark.range(r.from, r.to)),
    )

export const longRunMarks: Extension = EditorView.decorations.compute(
    ['doc'],
    marks,
)
