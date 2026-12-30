// app/src/editor/aiLines.ts
// The iridescent line under each line of a note that ai wrote. Core keeps which parts are ai's (core/src/aiLines/); this
// reads that when the note opens and whenever it changes, and carries it through what is typed meanwhile. A note that
// ai wrote whole has one line, under its title. The `editor.aiLines` setting hides them all.
import { Prec, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { createEffect, createRoot } from 'solid-js'
import { isAiLinesPath } from '../../../core/src/aiLines/place'
import { aiSpansOf, printLine, type Ledger } from '../../../core/src/aiLines/spans'
import { api } from '../api'
import { onServerChange } from '../serverVersion'
import { settings } from '../settings'
import { pushFailureToast } from '../ui/toastStore'
import { broughtBack, joinSpans, keepGone, linesOfAi, spansAfter, spansOutside, underlined, type AiSpan, type Gone } from './aiLineMarks'
import { columnEditors, columnHostFacet, columnPlace, noteViewOf, setColumnPlace } from './columnHost'
import type { EditorMenuItem } from './contextMenu'
import { frontmatterCloseLine } from './frontmatterUtils'
import { ExternalReload } from './reconcileDispatch'
import { groupTableBlocks } from './tableModel'

/** `null` for a note with nothing of ai's. */
const setLedger = StateEffect.define<Ledger | null>()
const setShown = StateEffect.define<boolean>()
/** The numbers of the lines that are ai's no more; null for all. */
const clear = StateEffect.define<number[] | null>()
/** Sent to the columns of a note when its marks changed. */
const redraw = StateEffect.define<null>()

/** `titled`: whether the note shows its title above its text now. `isPart`: only a section of it is shown. */
type Options = { path: string; titled: (state: EditorState) => boolean; isPart?: boolean }

type Marks = Options & { gone: Gone; ledger: Ledger | null; spans: AiSpan[]; isShown: boolean; lines: number[]; isWhole: boolean }

/** The spans of a new ledger. A line it does not know was typed on since the save it tells of, and keeps its own. */
function spansOf(state: EditorState, ledger: Ledger | null, had: readonly AiSpan[]): AiSpan[] {
    if (!ledger) return []
    const known = new Set(ledger.lines)
    const kept = had.filter(s => !known.has(printLine(state.doc.lineAt(s.from).text)))
    return joinSpans([...aiSpansOf(ledger, state.doc.toString()), ...kept])
}

const drawn = (state: EditorState, marks: Omit<Marks, 'lines' | 'isWhole'>): Marks => {
    const isAny = marks.spans.length > 0
    return { ...marks, ...(isAny ? linesOfAi(state.doc, marks.spans, frontmatterCloseLine(state.doc.toString())) : { lines: [], isWhole: false }) }
}

const field = StateField.define<Marks>({
    create: () => ({ path: '', titled: () => false, gone: new Map(), ledger: null, spans: [], isShown: true, lines: [], isWhole: false }),
    update(marks, tr) {
        let { ledger, spans, isShown, gone } = marks
        if (tr.docChanged) {
            const isReload = tr.annotation(ExternalReload) === true
            if (spans.length > 0) {
                if (!isReload) keepGone(gone, tr.startState.doc, spans, tr.changes)
                spans = spansAfter(spans, tr.changes)
            }
            // a line cut and put back, moved or brought back by an undo is still whose it was
            const back = isReload
                ? ledger ? aiSpansOf(ledger, tr.state.doc.toString()) : []
                : broughtBack(gone, tr.state.doc, tr.changes, tr.isUserEvent('undo') || tr.isUserEvent('redo'))
            if (back.length > 0) spans = joinSpans([...spans, ...back])
        }
        for (const e of tr.effects) {
            if (e.is(setShown)) isShown = e.value
            if (e.is(setLedger)) [spans, ledger] = [spansOf(tr.state, e.value, spans), e.value]
            if (e.is(clear)) {
                spans = e.value ? spansOutside(tr.state.doc, spans, e.value) : []
                // the record is on its way without them, and an earlier wording of a cleared line stays cleared
                ledger = null
                gone = new Map()
            }
        }
        if (spans === marks.spans && ledger === marks.ledger && isShown === marks.isShown) return marks
        return drawn(tr.state, { path: marks.path, titled: marks.titled, isPart: marks.isPart, gone, ledger, spans, isShown })
    },
})

const underline = Decoration.mark({ class: 'cm-ai-line' })

/** Lines whose text is not drawn as it is written: the marks of a code block, a rule. */
const isBare = (text: string): boolean => /^\s*(?:>\s?)*\s*(?:`{3,}|~{3,}|(?:[-*_]\s*){3,}$)/.test(text)

/** The lines of a note that carry an underline: the first one alone of a note that is ai's whole and shows no title. */
const linesToDraw = (state: EditorState): number[] => {
    const { isShown, isWhole, isPart, lines, titled } = state.field(field)
    return !isShown ? [] : !isWhole || isPart ? lines : titled(state) ? [] : lines.slice(0, 1)
}

/** How many lines of the note stand before the text `view` holds: some for a column, none for the note itself. */
const linesBefore = (view: EditorView): number => {
    const at = view.state.field(columnPlace, false) ?? 0
    const { doc } = noteViewOf(view).state
    return at > doc.length ? doc.lines : doc.lineAt(at).number - 1
}

/** The same lines, by their numbers in the text that `view` holds. */
function linesHere(view: EditorView): number[] {
    const note = noteViewOf(view)
    if (!note.state.field(field, false)) return []
    const before = linesBefore(view)
    return linesToDraw(note.state).flatMap(n => (n > before && n - before <= view.state.doc.lines ? [n - before] : []))
}

function underlines({ doc }: EditorState, lines: readonly number[]): DecorationSet {
    const out: Range<Decoration>[] = []
    for (const n of lines) {
        const line = doc.line(n)
        const { from, to } = underlined(line.text)
        if (to > from && !isBare(line.text)) out.push(underline.range(line.from + from, line.from + to))
    }
    return Decoration.set(out)
}

/** The parts of the text that are drawn as one element (a table, a callout, a diagram), with whether each is ai's: a
 *  table by its rows, any other where half of its lines or more are. */
function drawnParts(view: EditorView, lines: ReadonlySet<number>): [Element, boolean][] {
    const { doc } = view.state
    const out: [Element, boolean][] = []
    for (const el of view.contentDOM.children) {
        if (el.matches('.cm-line, .cm-gap') || el.querySelector('[data-note-columns]')) continue
        const at = view.posAtDOM(el)
        const { from, to } = view.lineBlockAt(at)
        const first = doc.lineAt(from).number
        // one that stands beside a line, such as the title above the first, replaces none
        if ([el.previousElementSibling, el.nextElementSibling].some(n => n?.matches('.cm-line') && doc.lineAt(view.posAtDOM(n)).number === doc.lineAt(at).number)) continue
        const table = el.querySelector('table.cm-table-rendered')
        const { startLine } = (table && groupTableBlocks(doc).byLine.get(first)) || {}
        if (table && startLine !== undefined) {
            // the line under a table's header is no row of it
            for (const cell of table.querySelectorAll<HTMLElement>('[data-c="0"]')) {
                const row = Number(cell.dataset.r)
                out.push([cell.parentElement!, lines.has(startLine + (row > 0 ? row + 1 : 0))])
            }
            continue
        }
        let own = 0
        let all = 0
        for (let n = first; n <= doc.lineAt(to).number; n++) {
            if (!doc.line(n).text.trim()) continue
            all++
            if (lines.has(n)) own++
        }
        out.push([el, own > 0 && own * 2 >= all])
    }
    return out
}

/** Draws the lines in a note's own editor, and in the editor of each of its columns. */
const draw = ViewPlugin.fromClass(
    class {
        decorations: DecorationSet = Decoration.none
        private lines: number[] = []

        constructor(private readonly view: EditorView) {
            this.set()
        }

        private set() {
            this.lines = linesHere(this.view)
            this.decorations = underlines(this.view.state, this.lines)
            this.markParts()
        }

        private markParts() {
            this.view.requestMeasure({
                key: this,
                read: view => drawnParts(view, new Set(this.lines)),
                write: parts => parts.forEach(([el, isAi]) => el.toggleAttribute('data-ai-part', isAi)),
            })
        }

        update(u: ViewUpdate) {
            const isColumn = u.state.facet(columnHostFacet) !== null
            const isNews = isColumn
                ? u.transactions.some(tr => tr.effects.some(e => e.is(redraw) || e.is(setColumnPlace)))
                : u.startState.field(field) !== u.state.field(field)
            if (isNews) this.set()
            else if (u.docChanged) this.decorations = this.decorations.map(u.changes)
            // a part comes and goes as the note scrolls and as the caret enters it
            if (!isNews && (u.docChanged || u.viewportChanged || u.geometryChanged || u.selectionSet)) this.markParts()
            if (isNews && !isColumn) queueMicrotask(() => columnEditors(u.view).forEach(v => v.dispatch({ effects: redraw.of(null) })))
        }
    },
    { decorations: v => v.decorations },
)

/** The same marks in a column of a note, whose text is a part of the note's. */
export const aiLinesInColumn = (): Extension => Prec.lowest(draw)

/** How long to wait for more news of the marks before asking for them. */
const SETTLE_MS = 120

const follow = (path: string) =>
    ViewPlugin.define(view => {
        let timer: ReturnType<typeof setTimeout> | undefined
        let isGone = false
        let asked = 0
        const load = async () => {
            const mine = ++asked
            const ledger = await api.aiLines(path).catch(() => undefined)
            // without an answer the marks stay as they are
            if (ledger === undefined || isGone || mine !== asked) return
            if (JSON.stringify(ledger) !== JSON.stringify(view.state.field(field).ledger)) view.dispatch({ effects: setLedger.of(ledger) })
        }
        void load()
        const stop = onServerChange(({ paths }) => {
            if (paths.length > 0 && !paths.some(isAiLinesPath)) return
            clearTimeout(timer)
            timer = setTimeout(() => void load(), SETTLE_MS)
        })
        const dispose = createRoot(dispose => {
            createEffect(() => {
                const isShown = settings.editor.aiLines
                queueMicrotask(() => !isGone && view.dispatch({ effects: setShown.of(isShown) }))
            })
            return dispose
        })
        return {
            destroy() {
                isGone = true
                clearTimeout(timer)
                stop()
                dispose()
            },
        }
    })

/** Underlines what ai wrote in the note at `path`. */
export function aiLines({ path, titled, isPart }: Options): Extension {
    return [
        field.init(() => ({ path, titled, isPart, gone: new Map(), ledger: null, spans: [], isShown: settings.editor.aiLines, lines: [], isWhole: false })),
        // outside every other mark of the line, so one underline runs under all of it
        Prec.lowest(draw),
        EditorView.contentAttributes.compute([field], (state): Record<string, string> => {
            const { isShown, isWhole, isPart } = state.field(field)
            return isShown && isWhole && !isPart && titled(state) ? { 'data-ai-whole': '' } : {}
        }),
        follow(path),
    ]
}

/** The rows for a right-click in `view`, after its caret is set; `at`: the place clicked, when a caret cannot
 *  stand there. */
export function aiLineMenuItems(view: EditorView, at?: { from: number; to: number }): EditorMenuItem[] {
    const note = noteViewOf(view)
    const marks = note.state.field(field, false)
    if (!marks?.isShown || marks.lines.length === 0) return []
    // a part drawn as one element is cleared as one
    const { main } = view.state.selection
    const clicked = at ?? { from: view.lineBlockAt(main.from).from, to: view.lineBlockAt(main.to).to }
    const numberAt = (pos: number) => view.state.doc.lineAt(pos).number + linesBefore(view)
    const [from, to] = [numberAt(clicked.from), numberAt(clicked.to)]
    const here = marks.isWhole ? [] : marks.lines.filter(n => n >= from && n <= to)
    const drop = (lines: number[] | null) => () => {
        const text = note.state.doc.toString()
        note.dispatch({ effects: clear.of(lines) })
        view.focus()
        api.clearAiLines(marks.path, text, lines ?? undefined).catch(e => pushFailureToast(`could not clear the ai mark: ${(e as Error).message}`, e))
    }
    const rows: EditorMenuItem[] = []
    if (here.length > 0) rows.push({ label: here.length > 1 ? 'Clear ai marks here' : 'Clear ai mark', icon: 'Eraser', onSelect: drop(here) })
    rows.push({ label: 'Clear ai marks in note', icon: 'Eraser', onSelect: drop(null) })
    rows[0]!.separatorBefore = true
    return rows
}
