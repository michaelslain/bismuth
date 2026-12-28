// app/src/editor/listNumbers.ts
//
// Keeps a numbered list counting on after an edit. The new numbers join the edit's own transaction,
// so one undo takes both back.
import {
    EditorState,
    MapMode,
    Transaction,
    type ChangeSet,
    type ChangeSpec,
    type Extension,
    type Text,
} from '@codemirror/state'
import { listItems, type List, type ListItem } from './listItems'

export type EditKind = {
    /** The person typed or deleted characters, so a marker that appears is the one they want. */
    byHand: boolean
    /** Enter continuing a list, which writes numbers of its own: they are counted again here. */
    enter: boolean
    /** Typing within lines. It leaves a number that did not count on from the one before it, and the
     *  ones after that. Any other edit recounts the rest of the list. */
    typing: boolean
}

/** What the edit does to the numbers of the lists it changes, against the document after it. A list
 *  none of whose items came, went or moved is left as it is. */
export function renumbered(before: Text, after: Text, changes: ChangeSet, kind: EditKind): ChangeSpec[] {
    const items = listItems(after)
    if (!items.some(it => it.number !== null)) return []

    // An item is the same one after the edit when its marker's last character is still there.
    const byDelim = new Map(items.map(it => [it.delimAt, it]))
    const was = new Map<ListItem, ListItem>()
    const kept = new Set<ListItem>()
    for (const old of listItems(before)) {
        const at = changes.mapPos(old.delimAt, 1, MapMode.TrackAfter)
        const now = at === null ? undefined : byDelim.get(at)
        if (!now || (now.number === null) !== (old.number === null)) continue
        was.set(now, old)
        kept.add(old)
    }
    const setByHand = (it: ListItem) => {
        const old = was.get(it)
        return old ? !kind.enter && old.number !== it.number : kind.byHand
    }
    /** Its number before any new count. */
    const ownNumber = (it: ListItem) => (kind.enter ? was.get(it)?.number : null) ?? it.number!
    const sameParent = (it: ListItem, old: ListItem) =>
        it.parent ? !!old.parent && was.get(it.parent) === old.parent : !old.parent

    /** Whether its marker came with the edit, and not only the reading of its line as an item. */
    const inserted = (it: ListItem) => {
        let found = false
        changes.iterChangedRanges((_a, _b, from, to) => {
            found ||= from <= it.delimAt && it.delimAt < to
        })
        return found
    }
    /** Where, in the list before the edit, the count `it` belongs to starts: a list can hold several
     *  to the person, parted by a blank line and a number that does not count on. */
    const head = (it: ListItem): ListItem => {
        for (; it.index > 0; it = it.list.items[it.index - 1]!) {
            const countsOn = it.number === it.list.items[it.index - 1]!.number! + 1
            if (!countsOn && (it.afterBlank || kind.typing)) return it
        }
        return it
    }
    /** Whether nothing is left of its count above it. */
    const firstOfCount = (old: ListItem) =>
        !old.list.items.slice(head(old).index, old.index).some(it => kept.has(it))

    const start = (list: List): number => {
        const first = list.items[0]!
        const own = ownNumber(first)
        if (was.get(first)?.index === 0 || setByHand(first)) return own
        if (!was.has(first) && !inserted(first)) return own
        const survivor = list.items.find(it => was.has(it))
        if (!survivor) return own
        const old = was.get(survivor)!
        // The items above it are gone: the list goes on from the number it started with.
        if (firstOfCount(old)) {
            const from = head(old)
            if (from === old) return survivor === first ? own : old.index === 0 ? old.number! : own
            // The number is being typed over: the next key says what it is.
            const at = changes.mapPos(from.delimAt, 1, MapMode.TrackAfter)
            return kind.typing && at !== null ? Math.min(1, from.number!) : from.number!
        }
        return sameParent(survivor, old) || (kind.typing && !kind.enter) ? own : 1
    }

    /** Whether an item below the first keeps the number it has. */
    const staysPut = (it: ListItem, previous: number): boolean => {
        const old = was.get(it)
        if (!old) {
            if (!inserted(it)) return true
            // Put in between items that count on, it joins them.
            const below = it.list.items.slice(it.index).find(b => was.has(b))
            const last = !below || (was.get(below)!.index > 0 && head(was.get(below)!) === was.get(below))
            return it.afterBlank && last && (it.number === 1 || it.number! > previous + 1)
        }
        if (old.index === 0) {
            // A list that starts over under a blank line is its own list to the person, unless an item
            // came above it in a list that has blank lines between its items.
            const above = was.get(it.list.items[it.index - 1]!)
            const second = old.list.items[1]
            const loose = second?.afterBlank && head(second) === old
            const apart = above ? above.list !== old.list : !loose
            if (it.afterBlank && sameParent(it, old) && apart) return true
            // Typing that joins two lists, by text between them, changes neither.
            return kind.typing && (was.has(it.list.items[it.index - 1]!) || old.number! > previous + 1)
        }
        const countsOn = old.number === old.list.items[old.index - 1]!.number! + 1
        if (countsOn) return false
        return kind.typing || (old.afterBlank && (it.afterBlank || old.number !== 1))
    }

    const out: ChangeSpec[] = []
    for (const list of new Set(items.map(it => it.list))) {
        const first = list.items[0]!
        if (first.number === null) continue
        // A whole list that comes with the edit brings the numbers it should have.
        if (!list.items.some(it => was.has(it))) continue
        let previous = start(list)
        let counting = previous !== (was.get(first)?.number ?? null)
        // `08`, `09`, `10`: the zeros in front follow the list.
        let width = 0
        const write = (it: ListItem, number: number) => {
            previous = number
            const digits = after.sliceString(it.markerFrom, it.delimAt)
            if (digits[0] === '0') width = digits.length
            else if (digits.length < width) width = 0
            if (number === it.number) return
            out.push({ from: it.markerFrom, to: it.delimAt, insert: String(number).padStart(width, '0') })
        }
        write(first, previous)
        for (const it of list.items.slice(1)) {
            const above = list.items[it.index - 1]!
            const old = was.get(it)
            const oldAbove = old && old.index > 0 ? old.list.items[old.index - 1] : undefined
            if (!oldAbove || was.get(above) !== oldAbove) counting = true
            if (setByHand(it)) {
                counting = true
                write(it, it.number!)
            } else if (!counting) {
                write(it, ownNumber(it))
            } else if (staysPut(it, previous)) {
                counting = false
                write(it, ownNumber(it))
            } else if (
                // The first of its count is gone from between two lists: this one starts it now.
                old && it.afterBlank && head(old).index > 0 && firstOfCount(old) &&
                was.has(above) && head(was.get(above)!) !== head(old)
            ) {
                write(it, head(old).number!)
            } else write(it, previous + 1)
        }
    }
    return out
}

/** The part of a line that decides what list it belongs to: for an item everything up to its text. */
function role(text: string): string {
    const item = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(text)
    if (item) return item[0] + (/^[-*_ \t]*$/.test(text) ? text : '')
    if (!text.trim()) return ''
    return /^[ \t]*[A-Za-z]/.test(text) ? /^[ \t]*/.exec(text)![0] + 'a' : text
}

/** Whether the edit can change a list: most keystrokes only change an item's own words. */
function touchesLists(before: Text, after: Text, changes: ChangeSet): boolean {
    let touched = false
    changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        if (touched) return
        const a = before.lineAt(fromA)
        const b = after.lineAt(fromB)
        touched = toA > a.to || toB > b.to || role(a.text) !== role(b.text)
    })
    return touched
}

const crossesLines = (tr: Transaction): boolean => {
    let found = false
    tr.changes.iterChangedRanges((from, to) => {
        found ||= tr.startState.doc.lineAt(from).to < to
    })
    return found
}

/** Only an edit the person makes: a reload, an undo or a value written by the app keeps its numbers. */
export const listNumbers: Extension = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !tr.annotation(Transaction.userEvent)) return tr
    if (tr.isUserEvent('undo') || tr.isUserEvent('redo')) return tr
    if (!touchesLists(tr.startState.doc, tr.newDoc, tr.changes)) return tr
    const dedent = tr.isUserEvent('delete.dedent')
    const cut = tr.isUserEvent('delete.cut')
    const typed = tr.isUserEvent('input.type') || tr.isUserEvent('input.replace')
    const enter = tr.annotation(Transaction.userEvent) === 'input'
    const deleted = tr.isUserEvent('delete') && !dedent && !cut
    const changes = renumbered(tr.startState.doc, tr.newDoc, tr.changes, {
        byHand: typed || deleted,
        enter,
        typing: (typed || enter || deleted) && !crossesLines(tr),
    })
    return changes.length ? [tr, { changes, sequential: true }] : tr
})
