// app/src/editor/itemCodePaste.ts
//
// What is pasted or dropped into the code of a list item goes in under the item's text: a line left of
// it would end the item, and the code with it. The spaces join the paste's own transaction, so one undo
// takes both back. Code in a quote is the same: each line of it stands behind the quote's `>` marks.
import { ChangeSet, EditorState, type Extension, type Line, type Text } from '@codemirror/state'
import { quotesOf, readFences, unquote, type FenceHold } from '../../../core/src/codeFences'
import { columnOf, fenceAt } from './fences'

const EVENTS = ['input.paste', 'input.drop', 'move.drop']
/** The column a line's text starts at. */
const startOf = (text: string) => columnOf(/^[ \t]*/.exec(text)![0])

/** The code in a quote that a paste over `from`..`to` goes into, and what its lines stand behind. */
function quotedCode(doc: Text, from: number, to: number): FenceHold | null {
    const line = doc.lineAt(from)
    if (!quotesOf(line.text)) return null
    const { code, closer, held } = readFences([...doc.iterLines()])
    let open = line.number - 1
    while (code[open] && !held.has(open)) open--
    const hold = code[open] ? held.get(open) : undefined
    if (!hold?.quotes) return null
    let last = closer.get(open)!
    if (last < 0) for (last = open; code[last + 1] && !held.has(last + 1); ) last++
    if (line.number - 1 === closer.get(open) || doc.lineAt(to).number - 1 > last) return null
    // On the opening line, only what comes after the backticks is in the code.
    if (line.number - 1 === open && !/`{3}|~{3}/.test(line.text.slice(0, from - line.from))) return null
    return hold
}

/** The `>` marks a line of the quote starts with, up to `quotes` of them. */
const marksOf = (text: string, quotes: number) => text.slice(0, text.length - (unquote(text, quotes) ?? text).length)

type Edit = { from: number; to?: number; insert: string }

/** The edits that put the pasted lines `fromB`..`toB` of `doc` behind the marks of the quote whose code
 *  they went into on `line`. What stood behind the paste comes from `tailAt` on `tail`. */
function quotePasted(doc: Text, fromB: number, toB: number, hold: FenceHold, line: Line, tail: Line, tailAt: number): Edit[] {
    const first = doc.lineAt(fromB)
    const last = doc.lineAt(toB)
    if (first.number === last.number) return []
    const { quotes, indent } = hold
    const own = marksOf(line.text, quotes)
    const marks = /[ \t]$/.test(own) ? own : `${own} `
    const head = first.text.slice(0, fromB - first.from)
    const outside = !head.trim()
    // Behind the marks and still short of the item's text.
    const behind = outside ? null : unquote(head, quotes)
    const lacks = behind !== null && !behind.trim() ? Math.max(0, indent - columnOf(behind)) : 0
    // After a paste that ends in a line break, the last line is what stood behind the caret.
    const ends = toB === last.from
    const pasted: { line: Line; from: number; text: string }[] = []
    for (let n = first.number; n <= last.number - (ends ? 1 : 0); n++) {
        const l = doc.line(n)
        const from = n === first.number ? fromB : l.from
        pasted.push({ line: l, from, text: doc.sliceString(from, n === last.number ? toB : l.to) })
    }
    const edits: Edit[] = []
    const tailMarks = marksOf(tail.text, quotes).length - tailAt
    const quoted = (text: string) => quotesOf(text) >= quotes
    if ((pasted.length > 1 || quoted(pasted[0]!.text)) && pasted.slice(1).every(p => quoted(p.text))) {
        // Copied out of a quote: the lines bring their marks.
        const { from, text } = pasted[0]!
        if (outside && !quoted(text)) edits.push({ from: first.from, to: fromB, insert: marks + ' '.repeat(indent) })
        else if (!outside && quoted(text) && !(unquote(head, quotes) ?? 'x').trim())
            edits.push({ from, to: from + marksOf(text, quotes).length, insert: '' })
    } else {
        const short = pasted.some((p, i) => (i || outside || lacks) && p.text.trim() && startOf(p.text) < indent)
        const pad = short ? ' '.repeat(indent) : ''
        pasted.forEach((p, i) => {
            const insert = p.text.trim() ? marks + pad : marks.trimEnd()
            if (i) edits.push({ from: p.line.from, insert })
            else if (outside) edits.push({ from: p.line.from, to: fromB, insert })
            else if (pad && lacks) edits.push({ from: fromB, insert: ' '.repeat(lacks) })
        })
    }
    if (ends && tailAt) edits.push({ from: last.from, insert: marks + ' '.repeat(Math.max(0, indent - startOf(last.text))) })
    // What is left of the marks the paste went in among.
    else if (!ends && tailMarks > 0) edits.push({ from: toB, to: toB + tailMarks, insert: '' })
    return edits
}

export const itemCodePaste: Extension = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !EVENTS.some(e => tr.isUserEvent(e))) return tr
    const changes: Edit[] = []
    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        if (!inserted.length) return
        const before = tr.startState.doc
        const line = before.lineAt(fromA)
        const hold = quotedCode(before, fromA, toA)
        if (hold) {
            const tail = before.lineAt(toA)
            changes.push(...quotePasted(tr.newDoc, fromB, toB, hold, line, tail, toA - tail.from))
            return
        }
        const fence = fenceAt(before, line.number)
        if (!fence?.column || line.number === fence.close || before.lineAt(toA).number > fence.last) return
        // On the opening line, only what comes after the backticks is in the code.
        if (line.number === fence.open && !line.text.slice(0, fromA - line.from).includes(fence.marker)) return
        const { column } = fence
        const doc = tr.newDoc
        const first = doc.lineAt(fromB)
        const last = doc.lineAt(toB)
        // The first line counts when the paste starts it, short of the item's text.
        const head = first.text.slice(0, fromB - first.from)
        const starts = !head.trim() && columnOf(head) < column
        // After a paste that ends in a line break, the last line is what stood behind the caret.
        const old = last.number > first.number && toB === last.from ? last : null
        const pasted: Line[] = []
        for (let n = first.number + (starts ? 0 : 1); n <= last.number - (old ? 1 : 0); n++) {
            const l = doc.line(n)
            if (l.text.trim()) pasted.push(l)
        }
        const pad = (l: Line, spaces: number) => changes.push({ from: l.from, insert: ' '.repeat(spaces) })
        if (pasted.some(l => startOf(l.text) < column))
            for (const l of pasted) pad(l, l.number === first.number ? column - columnOf(head) : column)
        if (old && startOf(old.text) < column) pad(old, column - startOf(old.text))
    })
    if (!changes.length) return tr
    // A caret at a line's start stays after the spaces put there.
    const selection = tr.newSelection.map(ChangeSet.of(changes, tr.newDoc.length), 1)
    return [tr, { changes, selection, sequential: true }]
})
