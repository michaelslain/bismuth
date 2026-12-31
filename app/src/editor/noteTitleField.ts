// app/src/editor/noteTitleField.ts
// The state half of the inline note title (noteTitleWidget.tsx holds the widget): one block
// decoration at doc start. When the body's first heading repeats the title, the name shows once: with
// nothing above it that heading is the title and the widget steps aside; under properties the
// widget stays on top of them and the heading's line, with the blank ones before it, is left out of
// the view until the caret is in it. The text itself is never changed. JSX-free so it runs under `bun test`.
import {
    Decoration,
    EditorView,
    ViewPlugin,
    keymap,
    type DecorationSet,
    type WidgetType,
} from '@codemirror/view'
import {
    EditorSelection,
    Facet,
    Prec,
    StateEffect,
    StateField,
    type EditorState,
    type Extension,
    type Range,
} from '@codemirror/state'
import { HEAD_CHARS, headingRepeatingTitle, showsTitle, type FirstHeading } from './titleHeading'

/** Dispatched when the title changes without a doc change (a daemon page's subject arriving
 *  from a poll), so the field asks again whether the heading repeats it. */
export const titleChanged = StateEffect.define<null>()

/** Where the lines whose blocks are folded shut start (foldBlocks.ts). */
export const foldedLines = Facet.define<ReadonlySet<number>>()

/** True while the whole text has to stand where it is: ink is being drawn on it. */
export const wholeText = Facet.define<boolean, boolean>({ combine: v => v.some(Boolean) })

/** A press on the page is under way: nothing above the pointer may move until it is over. */
const pressing = StateEffect.define<boolean>()
/** A second click of a double click comes within this. */
const DOUBLE_CLICK_MS = 500

const leftOut = Decoration.replace({ block: true })

type Shown = { heading: FirstHeading | null; titled: boolean; hidden: boolean; pressed: boolean; deco: DecorationSet }

/** `title` is read on every doc change and on `titleChanged`. */
export function noteTitleField(
    title: () => string,
    widget: () => WidgetType,
    /** False in plain source, where every line of the file is shown. */
    mayLeaveOut = true,
): Extension {
    const headingOf = (state: EditorState) =>
        headingRepeatingTitle(state.doc.sliceString(0, Math.min(state.doc.length, HEAD_CHARS)), title())
    /** A selection that touches the line shows it, so nothing unseen is typed over. A folded heading
     *  stays, since its triangle is the way to open it, and so does one that ink is placed from. */
    const isHidden = (state: EditorState, h: FirstHeading | null) =>
        mayLeaveOut &&
        !!h?.underProperties &&
        !h.inked &&
        !state.facet(wholeText) &&
        !state.selection.ranges.some(r => r.from <= h.to && r.to >= h.bodyFrom) &&
        !state.facet(foldedLines).some(lines => lines.has(h.from))
    const build = (state: EditorState, heading: FirstHeading | null, pressed = false, was?: Shown): Shown => {
        const titled = showsTitle(heading)
        const hidden = isHidden(state, heading) && !(pressed && was && !was.hidden)
        const ranges: Range<Decoration>[] = []
        // Keep the mounted widget (and its edit state) while it stays shown.
        const kept = was?.titled ? was.deco.iter().value : null
        // `side: -1` keeps it before the first line; position 0 is always valid.
        if (titled) ranges.push((kept ?? Decoration.widget({ widget: widget(), block: true, side: -1 })).range(0))
        if (hidden) ranges.push(leftOut.range(heading!.bodyFrom, heading!.to))
        return { heading, titled, hidden, pressed, deco: Decoration.set(ranges) }
    }
    const field = StateField.define<Shown>({
        create: state => build(state, headingOf(state)),
        update: (was, tr) => {
            const recheck = tr.docChanged || tr.effects.some(e => e.is(titleChanged))
            const pressed = tr.effects.reduce((p, e) => (e.is(pressing) ? e.value : p), was.pressed)
            if (recheck) return build(tr.state, headingOf(tr.state), pressed, was)
            return pressed === was.pressed && isHidden(tr.state, was.heading) === was.hidden
                ? was
                : build(tr.state, was.heading, pressed, was)
        },
        provide: f => EditorView.decorations.from(f, v => v.deco),
    })
    /** The arrows stop at the line that is left out as at any other, which shows it. */
    const step = (forward: boolean, extend: boolean) => (view: EditorView) => {
        const { heading, hidden } = view.state.field(field)
        const { main, ranges } = view.state.selection
        if (!hidden || !heading || ranges.length > 1 || (!extend && !main.empty)) return false
        const to = view.moveVertically(main, forward).head
        const crossed = forward ? main.head < heading.bodyFrom && to > heading.to : main.head > heading.to && to < heading.bodyFrom
        if (!crossed) return false
        view.dispatch({ selection: EditorSelection.single(extend ? main.anchor : heading.to, heading.to), scrollIntoView: true, userEvent: 'select' })
        return true
    }
    /** The line leaves only once a click is over: gone at the first press, the second of a double click
     *  would land on other words. */
    const press = ViewPlugin.define(
        view => {
            let timer: ReturnType<typeof setTimeout> | undefined
            const over = () => {
                clearTimeout(timer)
                timer = setTimeout(() => view.dispatch({ effects: pressing.of(false) }), DOUBLE_CLICK_MS)
            }
            const ends = ['mouseup', 'dragend'] as const
            for (const e of ends) window.addEventListener(e, onEnd)
            function onEnd() {
                if (view.state.field(field).pressed) over()
            }
            return {
                down(e: MouseEvent) {
                    // The right button opens a menu, which can keep its mouseup.
                    if (e.button !== 0) return
                    clearTimeout(timer)
                    const { heading, pressed } = view.state.field(field)
                    if (heading?.underProperties && !pressed) view.dispatch({ effects: pressing.of(true) })
                },
                /** A key means the press is over, also when its mouseup never came. */
                key() {
                    clearTimeout(timer)
                    if (view.state.field(field).pressed) view.dispatch({ effects: pressing.of(false) })
                },
                destroy() {
                    clearTimeout(timer)
                    for (const e of ends) window.removeEventListener(e, onEnd)
                },
            }
        },
        { eventObservers: { mousedown(e) { this.down(e) }, keydown() { this.key() } } },
    )
    return [
        field,
        press,
        Prec.high(keymap.of([
            { key: 'ArrowDown', run: step(true, false), shift: step(true, true) },
            { key: 'ArrowUp', run: step(false, false), shift: step(false, true) },
        ])),
    ]
}
