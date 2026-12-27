// app/src/editor/showPart.ts
//
// One part of a note in an editor that holds all of it (`![[Note#Heading]]`, `![[Note#^id]]`): the
// document is the whole note, so it saves, merges and reloads as in a pane, and only the part is
// drawn and takes edits.
//
// The note's editor holds the range (`showPart`). It moves with the text, and is searched for by name
// again after a change made outside it (the file on disk, a task list put in order): a heading typed in
// the part, or a new name for it, holds, and another part of the same name is never taken for it. When
// the text leaves a doubt nothing shows, and the embed is built anew from the name (`partGone`).
// Side by side columns are editors of their own (columnsBlock.ts): each takes its share of the
// note's range (`showPartInColumn`), and the note's editor keeps a block the part cuts into whole.
import {
    EditorSelection,
    EditorState,
    Prec,
    StateEffect,
    StateField,
    Transaction,
    type ChangeSet,
    type ChangeSpec,
    type Extension,
    type Range,
    type Text,
    type TransactionSpec,
} from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from '@codemirror/view'
import { allSections, findSectionLines, headingName } from '../../../core/src/noteSection'
import { taskBlockOrder } from '../../../core/src/taskReorder'
import { columnHostFacet, columnPlace, setColumnPlace } from './columnHost'
import { columnsIn } from './columnsDoc'
import { ExternalReload } from './reconcileDispatch'

type Part = { from: number; to: number }

/** What an editor's state shares with the columns drawn in it. */
type Box = {
    /** A column has just taken an edit and is about to send it here. */
    sent: boolean
    /** On the note's editor: every column editor drawn in the note. */
    columns: Set<EditorView>
}

type Shown = {
    anchor: string
    /** The part of this editor's text that shows, as whole lines; null when all of it does. */
    part: Part | null
    /** Nothing shows: a column that holds nothing of the part, or a note without it. */
    away: boolean
    deco: DecorationSet
    box: Box
}

/** Where `anchor` (`Heading`, `Parent#Child`, `^id`) sits in a whole note, or null. */
export function sectionAt(doc: Text, anchor: string): { from: number; to: number } | null {
    const r = findSectionLines(doc.toString().split('\n'), anchor)
    return r && { from: doc.line(r.from + 1).from, to: doc.line(r.to).to }
}

const clamp = (n: number, from: number, to: number) => Math.min(Math.max(n, from), to)

function wholeLines(doc: Text, from: number, to: number): Part {
    const start = doc.lineAt(clamp(from, 0, doc.length))
    return { from: start.from, to: doc.lineAt(clamp(to, start.from, doc.length)).to }
}

// ── what is drawn ────────────────────────────────────────────────────────────────────────────

const gap = Decoration.replace({ block: true })

/** Everything before and after the part. A columns block the part cuts into stays, since its widget
 *  draws it: its columns hide the rest themselves. */
function hidden(doc: Text, part: Part | null): DecorationSet {
    if (!part) return Decoration.none
    let { from, to } = part
    for (const block of columnsIn(doc))
        if (block.from <= to && block.to >= from) {
            from = Math.min(from, block.from)
            to = Math.max(to, block.to)
        }
    const out: Range<Decoration>[] = []
    if (from > 0) out.push(gap.range(0, from - 1))
    if (to < doc.length) out.push(gap.range(to + 1, doc.length))
    return Decoration.set(out)
}

const shownAs = (was: Shown, doc: Text, part: Part | null, away = false): Shown => ({
    ...was,
    part,
    away,
    deco: hidden(doc, part),
})

const whole = (): Shown => ({
    anchor: '',
    part: null,
    away: false,
    deco: Decoration.none,
    box: { sent: false, columns: new Set() },
})

/** The part moved with the text: what is typed at either of its edges is inside it. */
const mapped = (part: Part, changes: ChangeSet, doc: Text): Part =>
    wholeLines(doc, changes.mapPos(part.from, -1), changes.mapPos(part.to, 1))

/** Longest common subsequence of two runs of lines: for each line of `a` its line in `b`, or -1. */
function pairLines(a: string[], b: string[]): number[] {
    const width = b.length + 1
    const run = new Uint32Array((a.length + 1) * width)
    for (let i = a.length - 1; i >= 0; i--)
        for (let j = b.length - 1; j >= 0; j--)
            run[i * width + j] =
                a[i] === b[j]
                    ? run[(i + 1) * width + j + 1]! + 1
                    : Math.max(run[(i + 1) * width + j]!, run[i * width + j + 1]!)
    const pairs = a.map(() => -1)
    for (let i = 0, j = 0; i < a.length && j < b.length; )
        if (a[i] === b[j]) pairs[i++] = j++
        else if (run[(i + 1) * width + j]! >= run[i * width + j + 1]!) i++
        else j++
    return pairs
}

/** Comparing more lines than this many by this many would hold up typing. */
const MAX_PAIRED = 2000 * 2000

type Lines = { from: number; to: number }

/** Where the part's own lines are after a change that reaches around it, null when none is left. One
 *  change may replace the text on both sides of the part along with it, so the lines are paired up
 *  rather than the ends of the change followed, which would take in everything between them. A changed
 *  line at an end is the part's only while as many lines stand there as before; more of them may be
 *  text written beside the part. */
function followLines(a: string[], b: string[], part: Lines): Lines | null {
    const first = part.from
    const last = part.to - 1
    let head = 0
    while (head < a.length && head < b.length && a[head] === b[head]) head++
    let tail = 0
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
    const midA = a.slice(head, a.length - tail)
    const midB = b.slice(head, b.length - tail)
    const pairs = midA.length * midB.length > MAX_PAIRED ? midA.map(() => -1) : pairLines(midA, midB)
    const pairOf = (i: number): number => {
        if (i < 0) return -1
        if (i >= a.length) return b.length
        if (i < head) return i
        if (i >= a.length - tail) return i + b.length - a.length
        const j = pairs[i - head]!
        return j < 0 ? -1 : j + head
    }
    const paired = (i: number) => i < 0 || i >= a.length || pairOf(i) >= 0
    // the nearest kept lines around each end, and as many changed lines between as stood there before
    let up = first - 1
    while (!paired(up)) up--
    let down = last + 1
    while (!paired(down)) down++
    const above = up < 0 ? -1 : pairOf(up)
    const below = pairOf(down)
    const lines = [...Array(last - first + 1).keys()].map(i => first + i)
    const empty = lines.every(i => !a[i]!.trim())
    // A blank line is like any other, so it alone does not say that the part is still there.
    const kept = lines.filter(i => paired(i) && (empty || a[i]!.trim()))
    if (!kept.length) return below - above === down - up ? { from: above + 1, to: below } : null
    const top = kept[0]!
    const end = kept.at(-1)!
    const from = paired(first) ? pairOf(first) : pairOf(top) - above === top - up ? above + first - up : pairOf(top)
    const to = paired(last) ? pairOf(last) : below - pairOf(end) === down - end ? below - (down - last) : pairOf(end)
    return { from, to: to + 1 }
}

const same = (x: Lines | null, y: Lines | null) => !!x && !!y && x.from === y.from && x.to === y.to

const withoutBlankEnd = (lines: string[], { from, to }: Lines): Lines => {
    while (to > from && !lines[to - 1]!.trim()) to--
    return { from, to }
}

type Section = Lines & { level: number; name: string; body: string[] }

const sectionsOf = (lines: string[]): Section[] =>
    allSections(lines).map(s => ({ ...s, body: lines.slice(s.from + 1, s.to).filter(l => l.trim()) }))

/** Whether section `s` still holds every line of `body`, in order. */
function holds(s: Section, body: string[]): boolean {
    let at = 0
    for (const line of s.body) if (at < body.length && line === body[at]) at++
    return at === body.length
}

/** Where section `mine` of the text before is in the text after. Sections that share its name are told
 *  apart by their place while there are as many as before, else by the lines they hold. Null when that
 *  leaves a doubt. */
function sectionAfter(before: Section[], after: Section[], mine: Section): Section | null {
    const old = before.filter(s => s.name === mine.name)
    const now = after.filter(s => s.name === mine.name)
    if (old.length === 1 && now.length === 1) return now[0]!
    const others = old.filter(s => s !== mine)
    if (old.length === now.length) {
        const there = now[old.indexOf(mine)]!
        const { length } = mine.body
        if (length && holds(there, mine.body)) return there
        // empty, or rewritten itself: in its place only when each of the others is still in its own
        const stayed = old.every((s, i) => s === mine || (s.body.length ? holds(now[i]!, s.body) : !now[i]!.body.length))
        const elsewhere =
            (length > 0 && now.some(s => s !== there && holds(s, mine.body))) ||
            others.some(s => s.body.length > 0 && holds(there, s.body))
        const known = !length || there.body.some(l => mine.body.includes(l))
        return stayed && known && !elsewhere ? there : null
    }
    if (!mine.body.length || others.some(s => holds(s, mine.body))) return null
    const names = new Set(before.map(s => s.name))
    const found = [...now, ...after.filter(s => s.level === mine.level && !names.has(s.name))].filter(s => holds(s, mine.body))
    return found.length === 1 ? found[0]! : null
}

/** Whether line `at` is under the headings `anchor` names above its last one (`Mon` in `Mon#Notes`). */
function underNamed(sections: Section[], anchor: string, at: number): boolean {
    const parents = anchor.split('#').filter(h => h.trim()).slice(0, -1).map(headingName)
    let found = 0
    for (const s of sections) if (s.from < at && s.to > at && s.name === parents[found]) found++
    return found === parents.length
}

const headingsIn = (sections: Section[], part: Lines) =>
    sections.filter(s => s.from >= part.from && s.from < part.to).map(s => `${s.level} ${s.name}`).join('\n')

/** Where the part's lines are after the app put the task list around them in order (taskFold.ts), null
 *  for any other change. Lines of the list that now stand between them show with them. */
function afterTaskOrder(tr: Transaction, part: Lines): Lines | null {
    if (tr.annotation(ExternalReload)) return null
    const swaps: { from: number; to: number; insert: string }[] = []
    tr.changes.iterChanges((from, to, _fromB, _toB, insert) => swaps.push({ from, to, insert: insert.toString() }), true)
    const [swap, ...more] = swaps
    if (!swap || more.length) return null
    const { doc } = tr.startState
    const old = doc.sliceString(swap.from, swap.to)
    const a = old.split('\n')
    const order = taskBlockOrder(a)
    if (old === swap.insert || order.map(i => a[i]).join('\n') !== swap.insert) return null
    const top = doc.lineAt(swap.from).number - 1
    const inPart = a.map((_, i) => i).filter(i => i + top >= part.from && i + top < part.to)
    if (!inPart.length) return null
    const places = inPart.map(i => order.indexOf(i))
    // lines of the part outside the list stay where they were
    return {
        from: Math.min(part.from < top ? part.from : Infinity, top + Math.min(...places)),
        to: Math.max(part.to > top + a.length ? part.to : 0, top + Math.max(...places) + 1),
    }
}

/** The part after a change that was not typed in it, null when it is gone or nothing tells which text
 *  it is now. A doubt is always null: what is typed next must never go into another part. */
function followed(anchor: string, part: Part, tr: Transaction): Part | null {
    const a = tr.startState.doc.toString().split('\n')
    const b = tr.state.doc.toString().split('\n')
    const was = {
        from: tr.startState.doc.lineAt(part.from).number - 1,
        to: tr.startState.doc.lineAt(part.to).number,
    }
    const core = withoutBlankEnd(a, was)
    const range = (r: Lines): Part => ({ from: tr.state.doc.line(r.from + 1).from, to: tr.state.doc.line(r.to).to })
    /** With the blank lines typed at its end. */
    const padded = (r: Lines | null): Part | null => {
        if (!r) return null
        let { to } = r
        while (to - r.to < was.to - core.to && to < b.length && !b[to]!.trim()) to++
        return range({ from: r.from, to })
    }
    if (core.to === core.from) {
        const near = followLines(a, b, was)
        if (!near || b.slice(near.from, near.to).some(l => l.trim())) return null
        // a blank line is like any other: it is the one beside a line that was beside it
        const above = (lines: string[], at: number) => lines.slice(0, at).findLast(l => l.trim())
        const below = (lines: string[], at: number) => lines.slice(at).find(l => l.trim())
        return above(a, was.from) === above(b, near.from) || below(a, was.to) === below(b, near.to) ? range(near) : null
    }
    const id = anchor.trim()
    if (id.startsWith('^')) {
        const once = [a, b].every(lines => lines.filter(l => l.trimEnd().endsWith(id)).length === 1)
        if (same(findSectionLines(a, id), core)) return once ? padded(findSectionLines(b, id)) : null
    }
    const ordered = afterTaskOrder(tr, core)
    if (ordered) return padded(ordered)
    const before = sectionsOf(a)
    const after = sectionsOf(b)
    const mine = before.find(s => same(s, core))
    const wasUnder = underNamed(before, anchor, core.from)
    const stillUnder = (all: Section[]) => all.filter(s => !wasUnder || underNamed(all, anchor, s.from))
    if (mine) return padded(sectionAfter(stillUnder(before), stillUnder(after), mine))
    // More than a name stands for, since the person typed on: it is where its first and last line are,
    // with the same headings in between.
    const near = followLines(a, b, core)
    if (!near || headingsIn(after, near) !== headingsIn(before, core)) return null
    if (wasUnder && !underNamed(after, anchor, near.from)) return null
    const ends = a[core.from] === b[near.from] && a[core.to - 1] === b[near.to - 1]
    if (!ends) return null
    // a template gives other parts the same headings and ends: then every line has to be there
    const inPart = (s: Section) => s.from >= core.from && s.from < core.to
    const likes = before.some(s => inPart(s) && before.some(o => !inPart(o) && o.name === s.name))
    if (!likes) return padded(near)
    const rest = b.slice(near.from, near.to)
    let at = 0
    for (const line of a.slice(core.from, core.to))
        if (line.trim()) {
            while (at < rest.length && rest[at] !== line) at++
            if (at++ >= rest.length) return null
        }
    return padded(near)
}

const drawing = (field: StateField<Shown>): Extension => [
    EditorView.decorations.from(field, v => v.deco),
    EditorView.atomicRanges.of(view => view.state.field(field).deco),
]

// ── what takes edits ─────────────────────────────────────────────────────────────────────────

/** Whether a change reaches beyond the part. */
function reaches(changes: ChangeSet, part: Part): boolean {
    let out = false
    changes.iterChangedRanges((from, to) => {
        if (from < part.from || to > part.to) out = true
    })
    return out
}

const boxOf = (state: EditorState): Box | undefined =>
    (state.field(columnField, false) ?? state.field(noteField, false))?.box

/** The number of a list item, with the space around it. */
const ITEM_NUMBER = /^[ \t]*\d+[.)]?[ \t]*$/

/** The share of an edit that lies in the part, for those that stand on their own piece by piece: a
 *  deletion (deleting the last line keeps the line break after it), a replace-all, and Enter in a
 *  numbered list, which also counts the items after it again. Null for any other, whose pieces belong
 *  together (moving a line past the end), and when nothing is left. */
function within(tr: Transaction, part: Part): TransactionSpec | null {
    const all = tr.isUserEvent('input.replace.all')
    const kept: ChangeSpec[] = []
    let typed = false
    let left = false
    let counted = false
    tr.changes.iterChanges((from, to, _fromB, _toB, insert) => {
        const inside = from >= part.from && to <= part.to
        const count =
            from > part.to && ITEM_NUMBER.test(insert.toString()) && ITEM_NUMBER.test(tr.startState.sliceDoc(from, to))
        if (count) return void (counted = true)
        if (insert.length) typed = true
        if (inside) return void kept.push({ from, to, insert })
        left = true
        if (!insert.length && to > part.from && from < part.to)
            kept.push({ from: Math.max(from, part.from), to: Math.min(to, part.to) })
    }, true)
    if ((typed && left && !all) || !kept.length) return null
    // the numbers left out are all below, so the caret the edit asked for is where it was
    return counted && tr.selection ? { changes: kept, selection: tr.selection } : { changes: kept }
}

/** Keep a person's edit, and the selection, inside the part. An edit
 *  with no user event is the app's own (a reload, a column catching up) and passes. */
function keepInside(tr: Transaction, field: StateField<Shown>): TransactionSpec | readonly TransactionSpec[] {
    const before = tr.startState.field(field)
    // A column's edit was checked there, and brings the blank lines that part it from its markers.
    const fromColumn = before.box.sent
    before.box.sent = false
    const typed = tr.docChanged && tr.annotation(Transaction.userEvent) !== undefined
    if (typed && !fromColumn && (before.away || (before.part && reaches(tr.changes, before.part)))) {
        const share = before.part && !before.away ? within(tr, before.part) : null
        if (!share) return []
        // read again by this filter, now as an edit inside the part
        return keepInside(
            tr.startState.update({
                ...share,
                userEvent: tr.annotation(Transaction.userEvent),
                scrollIntoView: tr.scrollIntoView,
                filter: false,
            }),
            field,
        )
    }
    const host = tr.startState.facet(columnHostFacet)
    if (typed && host) {
        const above = boxOf(host.parent.state)
        if (above) above.sent = true
    }
    if (!tr.selection && !tr.docChanged) return tr
    const { part } = tr.state.field(field)
    if (!part) return tr
    const sel = tr.newSelection
    const inside = (n: number) => clamp(n, part.from, part.to)
    if (sel.ranges.every(r => r.from >= part.from && r.to <= part.to)) return tr
    const ranges = sel.ranges.map(r => EditorSelection.range(inside(r.anchor), inside(r.head)))
    return [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }]
}

// Lowest precedence filters first: it reads the person's own edit, before the app adds to it.
const guard = (field: StateField<Shown>): Extension =>
    Prec.lowest(EditorState.transactionFilter.of(tr => (tr.startState.field(field, false) ? keepInside(tr, field) : tr)))

// ── the note's editor ────────────────────────────────────────────────────────────────────────

/** A note that does not hold the part: all of it is out of view and nothing is taken, until it does. */
const nothingOf = (was: Shown, doc: Text): Shown => ({
    ...was,
    part: null,
    away: true,
    deco: doc.length ? Decoration.set([gap.range(0, doc.length)]) : Decoration.none,
})

const noteField = StateField.define<Shown>({
    create: whole,
    update(value, tr) {
        if (!tr.docChanged) return value
        const { doc } = tr.state
        const was = value.part
        if (!was) {
            const found = sectionAt(doc, value.anchor)
            return found ? shownAs(value, doc, found) : nothingOf(value, doc)
        }
        // Undo takes back the app's own changes too, past the filter that keeps typing inside.
        const own = tr.annotation(Transaction.userEvent) !== undefined && !tr.isUserEvent('undo') && !tr.isUserEvent('redo')
        const around = tr.annotation(ExternalReload) || (!own && reaches(tr.changes, was))
        const now = around ? followed(value.anchor, was, tr) : mapped(was, tr.changes, doc)
        return now ? shownAs(value, doc, { from: now.from, to: now.to }) : nothingOf(value, doc)
    },
    provide: drawing,
})

/** Bring the columns to the note's part. After the columns block has put them in their places. */
const columnsFollow = Prec.lowest(
    EditorView.updateListener.of(u => {
        const now = u.state.field(noteField)
        if (!u.docChanged && u.startState.field(noteField) === now) return
        for (const view of now.box.columns) {
            const have = view.state.field(columnField)
            const next = columnShown(view.state, have)
            if (next.away !== have.away || next.part?.from !== have.part?.from || next.part?.to !== have.part?.to)
                view.dispatch({ effects: takeShare.of(null) })
        }
    }),
)

// A column is out of the row when it holds nothing of the part, and a row with such a column has no
// lines to pull or add at.
const rowWithAway = '.cm-columns-row:has(> .cm-column > .cm-editor[data-part-away])'
const awayTheme = EditorView.theme({
    '.cm-column:has(> .cm-editor[data-part-away])': { display: 'none' },
    [`${rowWithAway} > .cm-column > .cm-column-line, ${rowWithAway} > .cm-column-edge`]: { display: 'none' },
})

/** Show only the part of the note `anchor` names, and take edits only there. `start` is the range a
 *  rebuilt editor of the same text had. An anchor the note does not hold shows nothing. */
export function showPart(anchor: string, start?: { from: number; to: number }): Extension {
    return [
        // Above live preview's own widgets, which would otherwise draw over what is hidden.
        Prec.highest(
            noteField.init(state => {
                const part = start ? wholeLines(state.doc, start.from, start.to) : sectionAt(state.doc, anchor)
                const shown = { ...whole(), anchor }
                return part ? shownAs(shown, state.doc, part) : nothingOf(shown, state.doc)
            }),
        ),
        guard(noteField),
        columnsFollow,
        awayTheme,
    ]
}

// ── one side by side column ──────────────────────────────────────────────────────────────────

/** Sent to a column when its share of the note's part may have changed. */
const takeShare = StateEffect.define<null>()

/** A column's share of the note's part: the note's range, seen from where the column starts. */
function columnShown(state: EditorState, was: Shown): Shown {
    const host = state.facet(columnHostFacet)
    const note = host?.root.state.field(noteField, false)?.part
    const place = state.field(columnPlace, false)
    if (!host || !note || place === undefined) return shownAs(was, state.doc, null)
    const { length } = state.doc
    let end = place + length
    if (!length) {
        // A column with no text stands for the whole gap between its markers.
        const base = host.parent.state.field(columnPlace, false) ?? 0
        const span = columnsIn(host.parent.state.doc)
            .flatMap(block => block.columns)
            .find(c => c.empty && base + c.from === place)
        if (span) end = base + span.to
    }
    if (note.to < place || note.from > end) return shownAs(was, state.doc, null, true)
    if (note.from <= place && note.to >= end) return shownAs(was, state.doc, null)
    return shownAs(was, state.doc, length ? wholeLines(state.doc, note.from - place, note.to - place) : null)
}

const columnField = StateField.define<Shown>({
    create: state => columnShown(state, whole()),
    update(value, tr) {
        if (tr.effects.some(e => e.is(takeShare) || e.is(setColumnPlace))) return columnShown(tr.state, value)
        if (!tr.docChanged || !value.part) return value
        return shownAs(value, tr.state.doc, mapped(value.part, tr.changes, tr.state.doc))
    },
    provide: drawing,
})

const columnView = ViewPlugin.define(view => {
    const columns = view.state.facet(columnHostFacet)?.root.state.field(noteField, false)?.box.columns
    columns?.add(view)
    return { destroy: () => columns?.delete(view) }
})

/** A side by side column's editor in a note that shows one part. Does nothing in a note that shows
 *  whole. */
export function showPartInColumn(): Extension {
    return [
        Prec.highest(columnField),
        guard(columnField),
        columnView,
        EditorView.editorAttributes.of((view): Record<string, string> =>
            view.state.field(columnField).away ? { 'data-part-away': '' } : {},
        ),
    ]
}

// ── for the rest of the editor ───────────────────────────────────────────────────────────────

const shownOf = (state: EditorState): Shown | undefined =>
    state.field(columnField, false) ?? state.field(noteField, false)

/** The range that shows of this editor's own text, null when all of it does. On the note's editor it
 *  is the part itself, also when a columns block around the part is drawn; a column that holds
 *  nothing of the part gives an empty range at 0 (ask `isShown`). */
export function shownPart(state: EditorState): { from: number; to: number } | null {
    const shown = shownOf(state)
    return shown?.away ? { from: 0, to: 0 } : (shown?.part ?? null)
}

/** Whether the note's editor shows nothing, since the note does not hold the part. */
export const partGone = (state: EditorState): boolean => state.field(noteField, false)?.away ?? false

/** Whether position `pos` of this editor's text is in what shows. */
export function isShown(state: EditorState, pos: number): boolean {
    const shown = shownOf(state)
    if (!shown) return true
    return !shown.away && (!shown.part || (pos >= shown.part.from && pos <= shown.part.to))
}

/** Whether two states of one editor show the same range of their text. */
export function sameShown(a: EditorState, b: EditorState): boolean {
    const x = shownOf(a)
    const y = shownOf(b)
    return x?.away === y?.away && x?.part?.from === y?.part?.from && x?.part?.to === y?.part?.to
}
