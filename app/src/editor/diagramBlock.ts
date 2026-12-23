// app/src/editor/diagramBlock.ts
//
// The ```mermaid and ```vega-lite embedded blocks: a closed fence is replaced by its drawing (Diagram).
// Structure mirrors buttonBlock.ts: a double-click on the diagram, or the caret moving into the
// fence, reveals the raw source with line numbers, and it collapses once the caret leaves.
// livePreview (blockRegions.ts) skips these fences so they are not ALSO rendered as code
// blocks. A read-only view (a chat message, a comment) never reveals the source.
import { EditorView, WidgetType } from '@codemirror/view'
import { type EditorState, type Extension } from '@codemirror/state'
import Diagram from './Diagram'
import { locateBlockIndex } from './blockLocate'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'
import { fencedWidgetBlock } from './fencedWidgetBlock'
import { disposeSolid, mountSolid } from './solidWidget'
import { fenceRanges, type QueryRange } from './queryRanges'
import { DIAGRAM_LANGS, type DiagramLang } from './diagramInks'

export type DiagramRange = QueryRange & { lang: DiagramLang }

/** All closed diagram fences in the document, in order. A fresh array on every call. */
function diagramRanges(state: EditorState): DiagramRange[] {
    const text = state.doc.toString()
    return DIAGRAM_LANGS.filter(lang => text.includes('```' + lang))
        .flatMap(lang => fenceRanges(state, lang).map(r => ({ ...r, lang })))
        .sort((a, b) => a.from - b.from)
}

const block = fencedWidgetBlock({
    ranges: diagramRanges,
    bodyClass: 'cm-diagramblock-body',
    caretReveals: state => !state.readOnly,
})

class DiagramBlockWidget extends WidgetType {
    private view?: EditorView
    private dom?: HTMLElement

    constructor(
        readonly lang: DiagramLang,
        readonly source: string,
    ) {
        super()
    }

    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey(this.lang, this.source))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: DiagramBlockWidget): boolean {
        return other.lang === this.lang && other.source === this.source
    }

    private reveal = () => {
        const view = this.view,
            dom = this.dom
        if (!view || !dom || view.state.readOnly) return
        let pos: number
        try {
            pos = view.posAtDOM(dom)
        } catch {
            return
        }
        const ranges = diagramRanges(view.state)
        const index = locateBlockIndex(ranges, pos)
        const range = ranges[index]
        if (!range) return
        view.dispatch({
            effects: block.toggle.of(index),
            selection: { anchor: range.bodyFrom },
        })
        view.focus()
    }

    toDOM(view: EditorView): HTMLElement {
        this.view = view
        const container = document.createElement('div')
        container.className = 'bismuth-diagram-block'
        container.dataset.diagramBlock = ''
        this.dom = container
        container.addEventListener('dblclick', this.reveal)
        const { lang, source } = this
        mountSolid(container, () =>
            Diagram({ lang, source, onDrawn: () => view.requestMeasure() }),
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

// Left inset = CodeMirror's .cm-line padding (6px), so the diagram starts on the text column.
const diagramTheme = EditorView.theme({
    '.bismuth-diagram-block': { padding: '4px 0 4px 6px' },
})

/** The diagram embedded-block extension. */
export function diagramBlock(): Extension {
    return [
        diagramTheme,
        block.extension(r => new DiagramBlockWidget(r.lang, r.body)),
    ]
}
