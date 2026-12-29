// app/src/editor/partsMenu.ts
// Add a part, in the editor's right-click menu: the slash menu's page parts, put under what was
// clicked.
import { startCompletion } from '@codemirror/autocomplete'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { columnHostFacet, propertiesOf, takesEdits, takesParts } from './columnHost'
import { columnsIn, outsideColumns } from './columnsDoc'
import type { EditorMenuItem } from './contextMenu'
import { placeOnPage } from './embedPlace'
import { openSource } from './fencedWidgetBlock'
import { scanFences } from './fences'
import { mathBlockAt } from './mathBlock'
import { parseSnippet, SLASH_ITEMS } from './slashMenu'

/** Puts a block on lines of its own after the block or line at `pos`, a blank line either side. The
 *  caret goes where the snippet marks it, or with `below` on the empty line under the block. */
export function insertBlock(state: EditorState, pos: number, snippet: string, below = false): TransactionSpec {
    const { doc } = state
    let line = doc.lineAt(pos)
    // Whether `line` ends something whole, so what follows it is not more of the same.
    let ended = false
    const properties = propertiesOf(state)
    if (properties) {
        let close = doc.lineAt(properties.to)
        while (close.text.trimEnd() !== '---') close = doc.line(close.number + 1)
        if (line.number <= close.number) {
            line = close
            ended = true
        }
    }
    // A column ends a fence left open in it, so the lines under the columns are not its code.
    const fences = scanFences(state.facet(columnHostFacet) ? doc : outsideColumns(doc))
    const fence = fences.find(f => line.number >= f.open && line.number <= f.last)
    const { text, caret } = parseSnippet(snippet)
    // Nothing closes this fence, so all that follows it is code: the block goes above it. One in a list
    // item ends with the item, which a block under it does.
    if (fence && fence.close > doc.lines && fence.last === doc.lines && !fence.column) {
        const { from } = doc.line(fence.open)
        const before = fence.open > 1 && doc.line(fence.open - 1).text.trim() ? '\n' : ''
        return {
            changes: { from, insert: `${before}${text}\n\n` },
            selection: { anchor: from + before.length + (below ? text.length + 1 : caret) },
            scrollIntoView: true,
            userEvent: 'input',
        }
    }
    const math = fence ? null : mathBlockAt(state, line.from)
    if (fence || math) {
        line = doc.line(fence ? fence.last : math!.close)
        ended = true
    }
    const blocks = state.facet(columnHostFacet) ? [] : columnsIn(doc)
    const columns = blocks.find(s => line.from >= s.from && line.to <= s.to)
    const startsBlock = (n: number) =>
        fences.some(f => f.open === n) ||
        mathBlockAt(state, doc.line(n).from)?.open === n ||
        blocks.some(s => s.from === doc.line(n).from)
    if (columns) line = doc.lineAt(columns.to)
    // Text runs on to the lines under it: a block in the middle would cut a paragraph or table.
    else if (!ended && line.text.trim())
        while (line.number < doc.lines && doc.line(line.number + 1).text.trim() && !startsBlock(line.number + 1))
            line = doc.line(line.number + 1)

    const empty = !line.text.trim()
    const from = empty ? line.from : line.to
    const above = empty ? line.number > 1 && !!doc.line(line.number - 1).text.trim() : true
    const before = above ? (empty ? '\n' : '\n\n') : ''
    const under = line.number < doc.lines ? doc.line(line.number + 1).text.trim() : null
    const after = under === null ? '\n' : under ? '\n' : ''
    return {
        changes: { from, to: line.to, insert: before + text + after },
        selection: { anchor: from + before.length + (below ? text.length + 1 : caret) },
        scrollIntoView: true,
        userEvent: 'input',
    }
}

/** The Add a part row, with a flyout of every part. None where a part would not be drawn. In a note
 *  shown inside a page the part goes on the page, under that note. */
export function partMenuItems(view: EditorView): EditorMenuItem[] {
    const place = () => placeOnPage(view, view.state.selection.main.head)
    const on = place().view
    if (!on.state.facet(takesParts) || !takesEdits(on.state)) return []
    return [
        {
            label: 'Add a part',
            icon: 'LayoutGrid',
            onSelect: () => {},
            submenu: SLASH_ITEMS.filter(i => i.part).map(item => ({
                label: item.label,
                icon: item.icon,
                onSelect: () => {
                    const { view: page, pos } = place()
                    page.dispatch(insertBlock(page.state, pos, item.snippet, !item.reTrigger))
                    if (item.reTrigger) page.dispatch({ effects: openSource.of(page.state.selection.main.head) })
                    page.focus()
                    if (item.reTrigger) startCompletion(page)
                },
            })),
        },
    ]
}
