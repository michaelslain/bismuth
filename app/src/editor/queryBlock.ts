import {
    Decoration,
    DecorationSet,
    EditorView,
    ViewPlugin,
    WidgetType,
} from '@codemirror/view'
import {
    StateField,
    StateEffect,
    type EditorState,
    type Extension,
} from '@codemirror/state'
import { mountSolid, disposeSolid } from './solidWidget'
import { BaseView } from '../bases/BaseView'
import { parseQueryBlock } from '../../../core/src/bases/queryBlock'
import { numberedLine, codeLineNumberTheme } from './codeLineNumbers'
import { locateBlockIndex } from './blockLocate'
import { queryRanges, type QueryRange } from './queryRanges'
import { isBuilderRepresentable, parseQueryBlockBody } from '../bases/queryGen'
import openQueryBuilder from './openQueryBuilder'
import { replaceQueryBody } from './queryBuilderEdit'
import { QUERY_BLOCK_LOST_MESSAGE } from './queryBuilderInsert'
import { pushToast } from '../ui/toastStore'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'

// The ONE embedded block: ```query — the view INTO a base/notes. There is no ```base,
// ```view, or ```tasks block; everything that reads into a base/notes is a query (a
// base itself is a `type: base` md file, and tasks are queried with `tasks: <dsl>`).
//
// The fence is replaced by the rendered view, so the raw query never shows on its own.
// Pressing the view's SOURCE icon REVEALS the raw fence inline in the editor (just the
// markdown — edited and auto-saved like any other text, no save dialog), and it collapses
// back to the rendered view as soon as the caret leaves the block. livePreview skips
// `query` fences so it doesn't also render them as a code block.
//
// The fence regex + range finder (`queryRanges`/`QueryRange`) live in queryRanges.ts, not here:
// this module transitively imports `../bases/BaseView` (a Solid component), which bun's test
// transform can't compile outside a .tsx or a dynamic import (the same trap
// cellEditorExtensions.ts documents for `livePreview`) — so the pure range math had to move out
// for queryBuilderEdit.test.ts to import it headlessly. Re-exported here for this file's other
// callers (reveal(), buildDecorations()) and any external caller that used to import it from here.
export { queryRanges, type QueryRange }

/** A body is a full inline base config when it declares a top-level base key. Flat
 *  query specs (of:/tasks:/where:/view:/group:/limit:/from:) match none of these. */
function looksLikeBaseConfig(body: string): boolean {
    return /^(views|filters|formulas|properties|schema|source)\s*:/m.test(body)
}

// Toggle a query block (by document-order index) between rendered and raw-editable.
const toggleQuerySource = StateEffect.define<number>()

/** Indices of query blocks currently revealed as raw source for inline editing. A block
 *  is added by the SOURCE icon and auto-removed once the caret is no longer inside it. */
const revealedField = StateField.define<Set<number>>({
    create: () => new Set(),
    update(value, tr) {
        let next = value
        for (const e of tr.effects) {
            if (e.is(toggleQuerySource)) {
                next = new Set(next)
                if (next.has(e.value)) next.delete(e.value)
                else next.add(e.value)
            }
        }
        if ((tr.selection || tr.docChanged) && next.size) {
            const ranges = queryRanges(tr.state)
            const head = tr.state.selection.main.head
            const stillIn = new Set<number>()
            next.forEach(i => {
                const r = ranges[i]
                if (r && head >= r.from && head <= r.to) stillIn.add(i)
            })
            if (stillIn.size !== next.size) next = stillIn
        }
        return next
    },
})

class QueryBlockWidget extends WidgetType {
    private view?: EditorView
    private dom?: HTMLElement

    constructor(
        readonly source: string,
        readonly hostPath: string,
    ) {
        super()
    }

    // Remembered height for CodeMirror's height map while this block is unmeasured (blockHeights.ts).
    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey('query', this.source))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: QueryBlockWidget): boolean {
        return other.source === this.source && other.hostPath === this.hostPath
    }

    // Reveal THIS block's raw fence for inline editing: find its current index by DOM
    // position (robust to edits above) and drop the caret into its body. The position→index
    // rule is shared with graphBlock.ts (blockLocate.ts): it used to carry a `to + 1`
    // tolerance that made adjacent fences overlap, so of two ```query blocks separated by a
    // single newline, SOURCE on the second revealed the FIRST.
    private reveal = () => {
        const view = this.view,
            dom = this.dom
        if (!view || !dom) return
        let pos: number
        try {
            pos = view.posAtDOM(dom)
        } catch {
            return
        }
        const ranges = queryRanges(view.state)
        const idx = locateBlockIndex(ranges, pos)
        if (idx < 0) return
        view.dispatch({
            effects: toggleQuerySource.of(idx),
            selection: { anchor: ranges[idx].bodyFrom },
        })
        view.focus()
    }

    // Open the no-code query builder seeded from this block's CURRENT body, then write the
    // edited body back on confirm. The block index is re-located AT CONFIRM TIME (the same
    // posAtDOM → locateBlockIndex rule `reveal` uses above) rather than captured once at open —
    // the document can change while the modal is open (another edit above this block shifts
    // every later fence's index), so trusting an index captured at open time could write into
    // the wrong fence. `replaceQueryBody` itself still refuses a genuinely stale index (the
    // fence disappeared) rather than guessing.
    private editQuery = () => {
        openQueryBuilder({
            hostPath: this.hostPath,
            initial: parseQueryBlockBody(this.source),
            onConfirm: body => {
                const view = this.view,
                    dom = this.dom
                if (!view || !dom) return
                // The note's tab can be closed/switched while the modal is open — dispatching to
                // a destroyed view is a silent no-op (@codemirror/view never throws), so the
                // edited body would otherwise vanish with no sign anything went wrong.
                if (!view.dom.isConnected) {
                    pushToast(QUERY_BLOCK_LOST_MESSAGE)
                    return
                }
                let pos: number
                try {
                    pos = view.posAtDOM(dom)
                } catch {
                    return
                }
                const idx = locateBlockIndex(queryRanges(view.state), pos)
                if (idx < 0) return
                const spec = replaceQueryBody(view.state, idx, body)
                if (spec) view.dispatch(spec)
            },
        })
    }

    toDOM(view: EditorView): HTMLElement {
        this.view = view
        const container = document.createElement('div')
        container.className = 'bismuth-query-block'
        this.dom = container
        const embeddedSource = {
            onReveal: this.reveal,
            ...(isBuilderRepresentable(this.source)
                ? { onEditQuery: this.editQuery }
                : {}),
        }
        if (looksLikeBaseConfig(this.source)) {
            mountSolid(container, () =>
                BaseView({
                    source: this.source,
                    hostPath: this.hostPath,
                    embeddedSource,
                }),
            )
        } else {
            mountSolid(container, () =>
                BaseView({
                    view: parseQueryBlock(this.source),
                    hostPath: this.hostPath,
                    embeddedSource,
                }),
            )
        }
        return container
    }

    destroy(dom: HTMLElement): void {
        disposeSolid(dom)
    }

    ignoreEvent(): boolean {
        return true
    }
}

// A revealed-source fence line (the ```query / closing ``` lines): monospace, no number.
const queryBodyLine = Decoration.line({ class: 'cm-query-body' })

// Replace each ```query fence with its rendered view — except blocks currently revealed
// for inline source editing, which show as the raw fence in the editor's monospace code
// font (edited like any code, auto-saved). Revealed body lines carry their 1-based
// in-block line number (matching fenced code); the fence lines don't.
function buildDecorations(state: EditorState, hostPath: string): DecorationSet {
    const revealed = state.field(revealedField)
    const doc = state.doc
    const deco: ReturnType<Decoration['range']>[] = []
    queryRanges(state).forEach((r, i) => {
        if (revealed.has(i)) {
            const openLine = doc.lineAt(r.from).number
            const closeLine = doc.lineAt(r.to).number
            for (let ln = openLine; ln <= closeLine; ln++) {
                const line = doc.line(ln)
                const isBody = ln > openLine && ln < closeLine
                deco.push(
                    (isBody
                        ? numberedLine('cm-query-body', ln - openLine)
                        : queryBodyLine
                    ).range(line.from),
                )
            }
        } else {
            deco.push(
                Decoration.replace({
                    widget: new QueryBlockWidget(r.body, hostPath),
                    block: true,
                }).range(r.from, r.to),
            )
        }
    })
    return Decoration.set(deco, true)
}

// Monospace the revealed source, matching the editor's code font.
const queryTheme = EditorView.theme({
    '.cm-query-body': {
        fontFamily: 'var(--ui-font-stack)',
        fontSize: 'var(--code-font-size)',
    },
})

// Collapse any open source block when the user clicks outside it. (Selection-move
// collapse in revealedField handles keyboard nav, but clicking the rendered task widgets
// below doesn't move the caret — they swallow the event — so a click outside needs its
// own handler to feel automatic.)
const collapseOnClickOutside = EditorView.domEventHandlers({
    mousedown(e, view) {
        const revealed = view.state.field(revealedField)
        if (!revealed.size) return false
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
        const ranges = queryRanges(view.state)
        const toClose: number[] = []
        revealed.forEach(i => {
            const r = ranges[i]
            if (!r || pos == null || pos < r.from || pos > r.to) toClose.push(i)
        })
        if (toClose.length)
            view.dispatch({
                effects: toClose.map(i => toggleQuerySource.of(i)),
            })
        return false // never prevent the click itself
    },
})

// Keep the editor's scroll position when you tick a task inside a ```query block. The click
// toggles the task → the embedded view re-resolves and its rows change → the editor's scroll
// snaps to the TOP. (It isn't a CodeMirror scroll call, a scrollTop write, or a scrollIntoView
// — the browser resets the scroll when the block re-renders; CodeMirror fires no update for an
// embedded re-render, so the Editor's own external-reload scroll-repin never runs.) Rather than
// chase the exact reset path, snapshot the intended scrollTop on mousedown inside a query block
// and re-assert it for a short window covering the toggle round-trip (write → SSE → re-resolve).
// Native scrollTop writes win over whatever reset it, the content height always supports the
// position, and it's gated to clicks INSIDE a query block so ordinary editing scroll is untouched.
//
// A *native capture-phase* listener on scrollDOM is required (not EditorView.domEventHandlers):
// the widget's ignoreEvent() returns true, so CodeMirror skips its own handlers for events that
// originate inside the embedded view — a native listener fires regardless.
// Shared pin-ownership flag so the Editor's external-reload scroll-repin and this query-block
// pin don't fight over scrollTop during the same toggle round-trip. Whoever starts a pin first
// owns it for its window; the other backs off (it reads this flag) instead of writing a stale
// position. Module-level (one editor is focused at a time), reset when the window ends.
export let queryScrollPinActive = false

const preserveScrollOnTaskToggle = ViewPlugin.fromClass(
    class {
        private onDown: (e: MouseEvent) => void
        // Ends the pin window this plugin started, if one is running (set by onDown, cleared by it).
        private stopPin: (() => void) | null = null
        constructor(readonly view: EditorView) {
            this.onDown = (e: MouseEvent) => {
                const target = e.target as HTMLElement | null
                if (!target?.closest?.('.bismuth-query-block')) return
                const sc = view.scrollDOM
                const want = sc.scrollTop
                if (want === 0) return // already at top — nothing to preserve
                // Re-assert via setInterval (NOT requestAnimationFrame): the reset is a layout-phase
                // scroll clamp that lands AFTER rAF callbacks run, so an rAF correction gets overwritten
                // in the same frame. A timer fires after layout, so its write wins. The step only
                // reads/writes scrollTop (no layout-forcing reads), so it can't thrash. The window covers
                // the toggle round-trip (write → SSE → re-resolve); corrections are sub-frame so no flicker.
                //
                // Hardened (B24): instead of a fixed ~720ms, keep correcting until scrollTop has MATCHED
                // the target for several consecutive ticks (the reset has settled) — but cap at ~1500ms so
                // a never-settling case can't pin forever. This also covers keyboard/programmatic toggles,
                // whose reset can land later than a mouse toggle's.
                queryScrollPinActive = true
                let ticks = 0,
                    stable = 0
                const stop = () => {
                    window.clearInterval(id)
                    queryScrollPinActive = false
                    sc.removeEventListener('wheel', stop)
                    sc.removeEventListener('touchmove', stop)
                    if (this.stopPin === stop) this.stopPin = null
                }
                this.stopPin = stop
                const id = window.setInterval(() => {
                    if (Math.abs(sc.scrollTop - want) > 1) {
                        sc.scrollTop = want
                        stable = 0
                    } else stable++
                    // Stop early once it's held for ~6 ticks (120ms) after the round-trip likely fired,
                    // or at the hard cap (~1500ms at 20ms steps), whichever comes first.
                    if ((stable >= 6 && ticks >= 36) || ++ticks >= 75) stop()
                }, 20)
                // If the user starts scrolling within that window, stop re-asserting — don't fight them.
                sc.addEventListener('wheel', stop, { passive: true })
                sc.addEventListener('touchmove', stop, { passive: true })
            }
            view.scrollDOM.addEventListener('mousedown', this.onDown, true)
        }
        destroy() {
            // A pin window still running when the editor goes away must not keep writing to the
            // detached scroller or leave the shared flag set for the next editor.
            this.stopPin?.()
            this.view.scrollDOM.removeEventListener(
                'mousedown',
                this.onDown,
                true,
            )
        }
    },
)

// Factory: the editor passes a getter for the current note path. Rebuilds when the doc
// changes or a block's revealed state flips (host-path changes drop+remount the editor).
export function queryBlock(getHostPath: () => string | null): Extension {
    const decoField = StateField.define<DecorationSet>({
        create(state) {
            return buildDecorations(state, getHostPath() ?? '')
        },
        update(value, tr) {
            const revChanged =
                tr.startState.field(revealedField) !==
                tr.state.field(revealedField)
            if (tr.docChanged || revChanged)
                return buildDecorations(tr.state, getHostPath() ?? '')
            return value.map(tr.changes)
        },
        provide: f => EditorView.decorations.from(f),
    })
    return [
        revealedField,
        collapseOnClickOutside,
        preserveScrollOnTaskToggle,
        queryTheme,
        codeLineNumberTheme,
        decoField,
    ]
}
