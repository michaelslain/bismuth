// app/src/editor/graphBlock.ts
//
// The ```graph embedded block — a custom graph (nodes + edges) authored as a small DSL
// in the note body and rendered INLINE as an interactive canvas graph (the same renderer
// as the knowledge graph). The block is a full markdown ⇄ graph round-trip: editing the
// graph through the widget's tools (add node, connect/disconnect, rename, delete) writes
// the updated canonical markdown BACK into this same fence via an ordinary editor
// transaction, so it autosaves exactly like typed text and undoes with Cmd+Z.
//
// Structure mirrors queryBlock.ts (the ONE embedded-block precedent): the fence is
// replaced by the rendered widget; the widget's SOURCE control reveals the raw fence for
// inline text editing, which collapses back once the caret leaves the block; livePreview
// (blockRegions.ts) skips `graph` fences so they aren't ALSO rendered as code blocks.
// The DSL's pure parser/serializer live in core/src/graphBlock.ts (unit-tested round-trip).

import { EditorView, WidgetType } from '@codemirror/view'
import { type EditorState, type Extension } from '@codemirror/state'
import { mountSolid, disposeSolid } from './solidWidget'
import { EmbeddedGraph } from '../graph/EmbeddedGraph'
import { fencedWidgetBlock } from './fencedWidgetBlock'
import { fenceRanges } from './queryRanges'
import { locateBlockIndex } from './blockLocate'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'

const GRAPH_FENCE = 'graph'

interface GraphRange {
    from: number
    to: number
    bodyFrom: number
    body: string
}

/** A located block: its range AND its document-order index — which MUST be read off the
 *  same `graphRanges()` array (see `locate()`). */
interface GraphLocation {
    range: GraphRange
    index: number
}

/** All ```graph fences in the document, in order. Allocates a FRESH array of fresh
 *  objects on every call — never compare results across two calls by identity. */
function graphRanges(state: EditorState): GraphRange[] {
    return fenceRanges(state, GRAPH_FENCE)
}

const block = fencedWidgetBlock({
    ranges: graphRanges,
    bodyClass: 'cm-graphblock-body',
})

/** Document-order indices of the graph blocks currently revealed as raw source. Read-only
 *  window onto the block's revealed field for tests (the SOURCE button's observable outcome). */
export function revealedGraphBlocks(state: EditorState): ReadonlySet<number> {
    return state.field(block.revealed)
}

class GraphBlockWidget extends WidgetType {
    private view?: EditorView
    private dom?: HTMLElement

    constructor(readonly source: string) {
        super()
    }

    // Remembered height for CodeMirror's height map while this block is unmeasured (blockHeights.ts).
    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey('graph', this.source))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: GraphBlockWidget): boolean {
        return other.source === this.source
    }

    /** This block's CURRENT range AND document-order index, located by DOM position (robust
     *  to edits above). Both come from ONE graphRanges() call: the array is rebuilt with
     *  fresh object literals every call, so an index recovered by identity (`indexOf`)
     *  against a second array can never match.
     *
     *  The position→index rule itself is locateBlockIndex() (blockLocate.ts), shared with
     *  queryBlock.ts and unit-tested there. It must never resolve one block to a NEIGHBOUR:
     *  write() rewrites whatever range this returns, so an off-by-one here silently rewrites
     *  a fence the user did not touch. */
    private locate(): GraphLocation | null {
        const view = this.view,
            dom = this.dom
        if (!view || !dom) return null
        let pos: number
        try {
            pos = view.posAtDOM(dom)
        } catch {
            return null
        }
        const ranges = graphRanges(view.state)
        const index = locateBlockIndex(ranges, pos)
        return index < 0 ? null : { range: ranges[index], index }
    }

    // Reveal THIS block's raw fence for inline text editing and drop the caret into it.
    // Stays available while the source has parse errors — it is the ONLY way to fix them.
    private reveal = () => {
        const view = this.view
        if (!view) return
        const loc = this.locate()
        if (!loc) return
        view.dispatch({
            effects: block.toggle.of(loc.index),
            selection: { anchor: loc.range.bodyFrom },
        })
        view.focus()
    }

    // THE write-back half of the round-trip: replace this block's body with the new
    // canonical markdown via an ordinary transaction (undoable, autosaved like typing).
    private write = (newBody: string) => {
        const view = this.view
        if (!view) return
        const loc = this.locate()
        if (!loc || newBody === loc.range.body) return
        const { bodyFrom, body } = loc.range
        view.dispatch({
            changes: {
                from: bodyFrom,
                to: bodyFrom + body.length,
                insert: newBody,
            },
        })
    }

    toDOM(view: EditorView): HTMLElement {
        this.view = view
        const container = document.createElement('div')
        container.className = 'bismuth-graph-block'
        this.dom = container
        mountSolid(container, () =>
            EmbeddedGraph({
                source: this.source,
                onReveal: this.reveal,
                onChange: this.write,
            }),
        )
        return container
    }

    destroy(dom: HTMLElement): void {
        disposeSolid(dom)
    }

    ignoreEvent(): boolean {
        return true
    }
}

/** The ```graph embedded-block extension. */
export function graphBlock(): Extension {
    return block.extension(r => new GraphBlockWidget(r.body))
}
