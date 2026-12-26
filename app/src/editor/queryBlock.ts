import { EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import { type Extension } from '@codemirror/state'
import { createMemo, createSignal } from 'solid-js'
import { mountSolid, disposeSolid } from './solidWidget'
import { BaseView } from '../bases/BaseView'
import { parseQueryBlock } from '../../../core/src/bases/queryBlock'
import { fencedWidgetBlock } from './fencedWidgetBlock'
import { locateBlockIndex } from './blockLocate'
import { queryRanges, type QueryRange } from './queryRanges'
import { isBuilderRepresentable, parseQueryBlockBody } from '../bases/queryGen'
import openQueryBuilder from './openQueryBuilder'
import { replaceQueryBody, setQueryKey } from './queryBuilderEdit'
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

const block = fencedWidgetBlock({
    ranges: queryRanges,
    bodyClass: 'cm-query-body',
})

/** What a drawn block's DOM is mounted on, so a change to its keys updates it in place: an open
 *  settings panel stays open, and the view does not flash. */
const mounted = new WeakMap<
    HTMLElement,
    { source: () => string; setSource: (source: string) => void; hostPath: string }
>()

const isSliceBody = (body: string) => !looksLikeBaseConfig(body) && !!parseQueryBlock(body).days

class QueryBlockWidget extends WidgetType {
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

    updateDOM(dom: HTMLElement): boolean {
        const block = mounted.get(dom)
        if (!block || block.hostPath !== this.hostPath) return false
        // Other views read their base once, when they mount, so another body draws them anew.
        if (!isSliceBody(block.source()) || !isSliceBody(this.source)) return false
        block.setSource(this.source)
        return true
    }

    toDOM(view: EditorView): HTMLElement {
        const dom = document.createElement('div')
        dom.className = 'bismuth-query-block'
        const hostPath = this.hostPath
        const [source, setSource] = createSignal(this.source)

        // THIS block's current index, found by DOM position (robust to edits above), or -1. The
        // position→index rule is shared with graphBlock.ts (blockLocate.ts).
        const index = (): number => {
            try {
                return locateBlockIndex(queryRanges(view.state), view.posAtDOM(dom))
            } catch {
                return -1
            }
        }
        const write = (body: string) => {
            // The note's tab can be closed/switched while a modal is open: dispatching to a
            // destroyed view is a silent no-op (@codemirror/view never throws), so the edited body
            // would otherwise vanish with no sign anything went wrong.
            if (!view.dom.isConnected) {
                pushToast(QUERY_BLOCK_LOST_MESSAGE)
                return
            }
            // Located now, not when the edit began: the document can change while a modal is open.
            // `replaceQueryBody` itself still refuses an index whose fence is gone.
            const idx = index()
            const spec = idx < 0 ? null : replaceQueryBody(view.state, idx, body)
            if (spec) view.dispatch(spec)
        }
        // Reveal the raw fence for inline editing, the caret in its body.
        const reveal = () => {
            const idx = index()
            if (idx < 0) return
            view.dispatch({
                effects: block.toggle.of(idx),
                selection: { anchor: queryRanges(view.state)[idx].bodyFrom },
            })
            view.focus()
        }
        // The no-code query builder, seeded from the block's CURRENT body.
        const editQuery = () =>
            openQueryBuilder({
                hostPath,
                initial: parseQueryBlockBody(source()),
                onConfirm: write,
            })
        const embeddedSource = {
            onReveal: reveal,
            get onEditQuery() {
                return isBuilderRepresentable(source()) ? editQuery : undefined
            },
            onSetKeys: (keys: Record<string, string | undefined>) =>
                write(Object.entries(keys).reduce((body, [key, value]) => setQueryKey(body, key, value), source())),
            onSetKey: (key: string, value: string | undefined) => write(setQueryKey(source(), key, value)),
        }
        if (looksLikeBaseConfig(this.source)) {
            mountSolid(dom, () => BaseView({ source: this.source, hostPath, embeddedSource }))
        } else {
            mounted.set(dom, { source, setSource, hostPath })
            mountSolid(dom, () => {
                const query = createMemo(() => parseQueryBlock(source()))
                return BaseView({
                    get view() {
                        return query()
                    },
                    hostPath,
                    embeddedSource,
                })
            })
        }
        return dom
    }

    destroy(dom: HTMLElement): void {
        disposeSolid(dom)
    }

    ignoreEvent(): boolean {
        return true
    }
}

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

// Factory: the editor passes a getter for the current note path (host-path changes drop+remount
// the editor).
export function queryBlock(getHostPath: () => string | null): Extension {
    return [
        preserveScrollOnTaskToggle,
        block.extension(
            r => new QueryBlockWidget(r.body, getHostPath() ?? ''),
        ),
    ]
}
