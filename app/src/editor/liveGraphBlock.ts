// app/src/editor/liveGraphBlock.ts
//
// The ```live-graph block: the vault's own graph drawn in a note (LiveGraph). Not ```graph, which is
// a diagram whose nodes are written in the note. The caret moving into the fence, or the block's
// edit button, shows the source; it collapses once the caret leaves.
import { EditorView, WidgetType } from '@codemirror/view'
import type { EditorState, Extension } from '@codemirror/state'
import LiveGraph from '../graph/LiveGraph'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'
import { locateBlockIndex } from './blockLocate'
import { fencedWidgetBlock } from './fencedWidgetBlock'
import { LIVE_GRAPH_LANG, readLiveGraph } from './liveGraphSpec'
import { fenceRanges } from './queryRanges'
import { disposeSolid, mountSolid } from './solidWidget'

const ranges = (state: EditorState) => fenceRanges(state, LIVE_GRAPH_LANG, true)

const block = fencedWidgetBlock({
    ranges,
    bodyClass: 'cm-livegraph-body',
    caretReveals: state => !state.readOnly,
})

class LiveGraphWidget extends WidgetType {
    constructor(
        readonly body: string,
        readonly hostPath: string | null,
    ) {
        super()
    }

    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey(LIVE_GRAPH_LANG, this.body))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: LiveGraphWidget): boolean {
        return other.body === this.body && other.hostPath === this.hostPath
    }

    toDOM(view: EditorView): HTMLElement {
        const dom = document.createElement('div')
        dom.className = 'bismuth-live-graph-block'
        const reveal = () => {
            const found = ranges(view.state)
            const index = locateBlockIndex(found, view.posAtDOM(dom))
            const at = found[index]
            if (!at) return
            view.dispatch({ effects: block.toggle.of(index), selection: { anchor: at.bodyFrom } })
            view.focus()
        }
        mountSolid(dom, () =>
            LiveGraph({
                spec: readLiveGraph(this.body, this.hostPath),
                onReveal: view.state.readOnly ? undefined : reveal,
            }),
        )
        return dom
    }

    destroy(dom: HTMLElement): void {
        disposeSolid(dom)
    }

    ignoreEvent(): boolean {
        return true
    }
}

/** The ```live-graph extension. `getPath` is the note it runs in. */
export function liveGraphBlock(getPath: () => string | null): Extension {
    return [block.extension(r => new LiveGraphWidget(r.body, getPath()))]
}
