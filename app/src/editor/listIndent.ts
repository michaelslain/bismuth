// app/src/editor/listIndent.ts
//
// Tab and Shift+Tab on list items. An item goes in far enough to nest under the item above it, and out
// to the level of the item it is nested in, whatever widths the list was indented with. Lines outside
// a list move by one indent unit, as in CodeMirror. The numbers follow in listNumbers.ts.
import { EditorState, type ChangeSpec, type Line } from '@codemirror/state'
import type { Command } from '@codemirror/view'
import { indentLess, indentMore } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { columnOf } from './fences'
import { listItems, type ListItem } from './listItems'

/** The lines the selection covers. A range that only reaches the start of a line leaves it out. */
function selectedLines(state: EditorState): Line[] {
    const lines = new Map<number, Line>()
    for (const { from, to, empty } of state.selection.ranges)
        for (let pos = from; pos <= to; ) {
            const line = state.doc.lineAt(pos)
            if (empty || to > line.from) lines.set(line.number, line)
            pos = line.to + 1
        }
    return [...lines.values()].sort((a, b) => a.number - b.number)
}

function selectedItems(state: EditorState): Map<number, ListItem> {
    const byLine = new Map(listItems(state.doc).map(it => [it.line, it]))
    const found = new Map<number, ListItem>()
    for (const { number } of selectedLines(state)) {
        const item = byLine.get(number)
        if (item) found.set(number, item)
    }
    return found
}

/** Whether Shift+Tab has a list item to move out: one of the selected ones is indented. */
export const canOutdentList = (state: EditorState): boolean =>
    !state.readOnly && [...selectedItems(state).values()].some(it => it.column > 0)

const move =
    (dir: 1 | -1, onlyLists: boolean): Command =>
    view => {
        const { state } = view
        if (state.readOnly) return false
        const items = selectedItems(state)
        if (!items.size) return onlyLists ? false : (dir > 0 ? indentMore : indentLess)(view)
        const indent = state.facet(indentUnit)
        const unit = columnOf(indent)
        const by = new Map<ListItem, number>()
        for (const it of items.values()) {
            if (dir < 0) {
                by.set(it, it.column - (it.parent?.column ?? Math.max(0, it.column - unit)))
                continue
            }
            const above = it.list.items[it.index - 1]
            // Under an item that moves too, it keeps its place to that one.
            const along = (it.parent && by.get(it.parent)) ?? (above && by.get(above))
            by.set(it, along ?? Math.max(unit, (above?.contentColumn ?? 0) - it.column))
        }
        const changes: ChangeSpec[] = []
        // An item's further lines, when selected with it, move as far as it does.
        let last = unit
        for (const line of selectedLines(state)) {
            const item = items.get(line.number)
            if (item) last = by.get(item)!
            // Text under an item that is out as far as it goes still moves.
            else if (!last) last = unit
            const from = item?.indentFrom ?? line.from
            const space = /^[ \t]*/.exec(line.text.slice(from - line.from))![0]
            if (dir > 0) {
                const insert =
                    indent[0] === '\t'
                        ? '\t'.repeat(last / 4) + ' '.repeat(last % 4)
                        : ' '.repeat(last)
                if (line.text.trim()) changes.push({ from: from + space.length, insert })
                continue
            }
            const target = Math.max(0, columnOf(space) - last)
            let keep = space.length
            while (columnOf(space.slice(0, keep)) > target) keep--
            const insert = ' '.repeat(target - columnOf(space.slice(0, keep)))
            if (keep < space.length)
                changes.push({ from: from + keep, to: from + space.length, insert })
        }
        const set = state.changes(changes)
        view.dispatch({
            changes: set,
            selection: state.selection.map(set, 1),
            userEvent: dir > 0 ? 'input.indent' : 'delete.dedent',
        })
        return true
    }

/** Tab and Shift+Tab in a markdown editor. */
export const indentLines = move(1, false)
export const outdentLines = move(-1, false)

/** The same for an editor whose Tab does nothing outside a list. False there. */
export const indentListItem = move(1, true)
export const outdentListItem = move(-1, true)
