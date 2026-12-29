// app/src/editor/enterKeymap.ts
// Enter handling for the note editor: `enterLine` runs the first of these that applies.
//   0. closeMathBlock (mathBlockTyping.ts) — after an opening `$$`, adds its closing `$$`, then
//      continueItemCode — in the code of a list item, keeps under the item, then
//      keepSentenceNumber — under a sentence that ends in `1999.`, keeps the number.
//   1. continueMarkupOutsideMath — continues list/blockquote markup, but ONLY when the
//      caret is actually inside a list/blockquote (it returns false otherwise). The next
//      bullet always opens on the very next line: see `continueMarkupTight`.
//   2. continueOrderedList — a bismuth-owned fallback that continues a NUMBERED list whose
//      parse tree doesn't nest it as an OrderedList, so the vanilla command declined.
//   3. insertNewline — a PLAIN line break with no auto-indentation.
//
// The last one deliberately replaces CodeMirror's default `insertNewlineAndIndent`
// for the fall-through case. The markdown language's indentation service returns a
// non-zero indent for some non-list contexts (notably right after a ``` code fence and
// certain paragraph continuations), which leaked a stray leading space onto the new line
// and could push a closing ``` fence onto its own line, breaking the block. A plain
// newline keeps the previous line untouched and never indents a line that isn't in a
// list. This keymap must precede `defaultKeymap` so its Enter wins.
//
// It also carries Backspace → `deleteMarkupBackward` (deletes a list marker) and `listNumbers`, which
// keeps a numbered list counting on after any edit, and `itemCodePaste`. Every editor
// that mounts it builds `markdown({ addKeymap: false })`: markdown()'s own keymap binds the
// stock Enter at the same Prec.high, and sitting earlier in the extension tree it would win
// and the bindings below would never run.
import { keymap, type Command } from '@codemirror/view'
import { insertNewline } from '@codemirror/commands'
import {
    deleteMarkupBackward,
    insertNewlineContinueMarkupCommand,
} from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import {
    EditorSelection,
    Prec,
    type ChangeSpec,
    type StateCommand,
    type Extension,
} from '@codemirror/state'
import { isInMathBlock } from './mathBlock'
import { endsSentence, listItems } from './listItems'
import { itemCodePaste } from './itemCodePaste'
import { listNumbers } from './listNumbers'
import { fenceAt } from './fences'
import { closeMathBlock, stepOntoMathCloser } from './mathBlockTyping'

// An ordered-list line: indent, number, delimiter (`.` or `)`), gap, content.
const ORDERED_ITEM = /^(\s*)(\d+)([.)])([ \t]+|$)(.*)$/
// A following line that is itself an ordered item (indent, number) for renumbering siblings.
const ORDERED_PREFIX = /^(\s*)(\d+)[.)]([ \t]|$)/

// Fallback Enter handler for numbered lists whose parse tree DOESN'T nest them as an
// OrderedList — most reproducibly a `1.`/`2.` sublist indented under a wider parent marker
// (e.g. a `- [ ] task` checkbox at content column 6 with the editor's 4-space Tab), where
// Lezer treats the number lines as lazy paragraph text so `insertNewlineContinueMarkup`
// finds no ordered context and declines, emitting a numberless newline. Keying off the
// line's OWN captured indent makes continuation work regardless of parse nesting. This runs
// only after the vanilla command returned false (see the keymap ordering below), so top-level
// ordered lists — which parse correctly and are handled by the vanilla command — never reach it.
export const continueOrderedList: Command = ({ state, dispatch }) => {
    // Single caret only — never hijack a selection or a multi-cursor edit.
    if (state.selection.ranges.length !== 1) return false
    const range = state.selection.main
    if (!range.empty) return false
    const pos = range.from
    // A numbered-looking line inside a fenced code block or a `$$` math block is NOT list markup: e.g.
    // `1. not a list` inside ``` fences, or `1. x + y` inside display math. The vanilla command
    // declines in those contexts precisely because they aren't lists, so this fallback must too —
    // otherwise it injects a stray `2. ` into the user's code/math. isInMathBlock covers `$$`; the
    // syntax tree covers ``` fenced/inline code.
    if (isInMathBlock(state, pos)) return false
    for (let node = syntaxTree(state).resolveInner(pos, -1); ;) {
        if (/Code/.test(node.name)) return false // FencedCode / CodeBlock / CodeText / InlineCode
        const parent = node.parent
        if (!parent) break
        node = parent
    }
    const line = state.doc.lineAt(pos)
    const m = ORDERED_ITEM.exec(line.text)
    if (!m) return false // not an ordered-list line → let the plain insertNewline handle it
    const [, indent, numStr, delim, gap, content] = m
    // A line that is only a number is a list's empty item, or the end of a sentence (`1999.`).
    const numbered = (n: number) => listItems(state.doc).some(it => it.line === n && it.number !== null)
    if (!gap && !numbered(line.number)) return false
    // The caret must sit at/after the marker (`1.`), never before or inside the number.
    const markerEnd = line.from + indent.length + numStr.length + delim.length
    if (pos < markerEnd) return false

    // Empty item → end the list: clear the marker (and its indent) in place, matching the
    // vanilla command's behavior for a trailing empty ordered item (outdent, no `n+1.`).
    if (!content.trim()) {
        dispatch(
            state.update({
                changes: { from: line.from, to: line.to, insert: '' },
                selection: EditorSelection.cursor(line.from),
                scrollIntoView: true,
                userEvent: 'input',
            }),
        )
        return true
    }

    // Non-empty item → split at the caret and open the next marker keyed off this line's own
    // indent (not the parse tree). Text after the caret rides down onto the new line.
    const num = parseInt(numStr, 10)
    const insert = state.lineBreak + indent + (num + 1) + delim + ' '
    const changes: ChangeSpec[] = [{ from: pos, insert }]

    // Renumber following siblings at the SAME indent so the sequence stays contiguous,
    // stopping at the first line that isn't a same-indent ordered item (blank / lesser or
    // greater indent / non-ordered all end the run).
    let expected = num + 2
    for (let n = line.number + 1; n <= state.doc.lines; n++) {
        const l = state.doc.line(n)
        const mm = ORDERED_PREFIX.exec(l.text)
        if (!mm || mm[1] !== indent || (!mm[3] && !numbered(n))) break
        const from = l.from + mm[1].length
        changes.push({
            from,
            to: from + mm[2].length,
            insert: String(expected),
        })
        expected++
    }

    dispatch(
        state.update({
            changes,
            selection: EditorSelection.cursor(pos + insert.length),
            scrollIntoView: true,
            userEvent: 'input',
        }),
    )
    return true
}

// `insertNewlineContinueMarkup` mis-reads the closing `$$` of a display-math block that sits
// directly under a list item: CommonMark parses the block as lazy paragraph continuation INSIDE
// the ListItem, so the closing `$$` line looks like an empty list line and the command's
// delete-a-markup-level branch removes the `$$`. Decline inside any `$$` block so Enter falls
// through to a plain newline (there is never list markup to continue inside math anyway).
export const continueMarkupOutsideMath: Command = view => {
    if (isInMathBlock(view.state, view.state.selection.main.head)) return false
    try {
        return continueMarkupTight(view)
    } catch {
        // It looks for an item's number in its first 10 characters, and throws on one indented further.
        return false
    }
}

// CodeMirror's command never ends a list on an empty SECOND item: it pushes that item down a
// line instead, leaving a blank line above it (`nonTightLists: false` turns that off, so the
// empty item ends the list like every other empty item). And when a list's first two items
// are separated by a blank line it calls the list loose and puts a blank line before every new
// item; that branch has no option, so the blank `\n<indent>` chunk is cut out of the insert
// here. Every continuation insert is `\n` + markers, and markers never hold a line break, so
// an insert with a second line break is exactly that blank-line branch.
//
// The command also replaces the spaces and tabs before the caret along with its insert, so a
// space typed at the end of an item vanished on Enter. A continuation whose replaced span is
// only that whitespace starts its insert at the span's end instead, keeping what was typed.
const continueMarkup = insertNewlineContinueMarkupCommand({
    nonTightLists: false,
})

const continueMarkupTight: StateCommand = ({ state, dispatch }) =>
    continueMarkup({
        state,
        dispatch: tr => {
            const br = state.lineBreak
            const changes: ChangeSpec[] = []
            let rewritten = false
            tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
                let text = inserted.sliceString(0, inserted.length, br)
                let from = fromA
                const first = text.indexOf(br)
                const second =
                    first < 0 ? -1 : text.indexOf(br, first + br.length)
                if (second >= 0) {
                    text = text.slice(0, first) + text.slice(second)
                    rewritten = true
                }
                if (
                    text.startsWith(br) &&
                    toA > fromA &&
                    /^[ \t]+$/.test(state.sliceDoc(fromA, toA))
                ) {
                    from = toA
                    rewritten = true
                }
                changes.push({ from, to: toA, insert: text })
            })
            if (!rewritten) return dispatch(tr)
            const next = state.changes(changes)
            dispatch(
                state.update({
                    changes: next,
                    selection: state.selection.map(next, 1),
                    scrollIntoView: true,
                    userEvent: 'input',
                }),
            )
        },
    })

/** Enter in code that belongs to a list item: the new line stays under the item's text, since
 *  one left of it would end the item and the code with it. */
export const continueItemCode: StateCommand = ({ state, dispatch }) => {
    const { main, ranges } = state.selection
    if (ranges.length !== 1 || !main.empty) return false
    const line = state.doc.lineAt(main.head)
    const fence = fenceAt(state.doc, line.number)
    if (!fence?.column || line.number === fence.close) return false
    const lead = (line.number === fence.open && fence.marks) || /^[ \t]*/.exec(line.text)![0]
    if (main.head < line.from + lead.length) return false
    const own = lead !== fence.marks && line.text.trim()
    const insert = state.lineBreak + (own ? lead : ' '.repeat(fence.column))
    dispatch(
        state.update({
            changes: { from: main.head, insert },
            selection: EditorSelection.cursor(main.head + insert.length),
            scrollIntoView: true,
            userEvent: 'input',
        }),
    )
    return true
}

/** Enter after a number that ends a sentence, `1999.` alone on its line: CodeMirror takes it for an
 *  empty item and would delete it. The new line starts where this one does. */
export const keepSentenceNumber: StateCommand = ({ state, dispatch }) => {
    const { main, ranges } = state.selection
    if (ranges.length !== 1 || !main.empty) return false
    const line = state.doc.lineAt(main.head)
    if (!endsSentence(state.doc, line.number) || line.text.slice(main.head - line.from).trim()) return false
    const insert = state.lineBreak + /^[ \t>]*/.exec(line.text)![0]
    dispatch(
        state.update({
            changes: { from: main.head, insert },
            selection: EditorSelection.cursor(main.head + insert.length),
            scrollIntoView: true,
            userEvent: 'input',
        }),
    )
    return true
}

/** What Enter does in a markdown editor: the first of these that applies. */
export const enterLine: Command = view =>
    closeMathBlock(view) ||
    continueItemCode(view) ||
    keepSentenceNumber(view) ||
    continueMarkupOutsideMath(view) ||
    continueOrderedList(view) ||
    insertNewline(view)

export const enterKeymap: Extension = [
    listNumbers,
    itemCodePaste,
    Prec.high(stepOntoMathCloser),
    Prec.high(
        keymap.of([
            { key: 'Enter', run: enterLine },
            { key: 'Backspace', run: deleteMarkupBackward },
        ]),
    ),
]
