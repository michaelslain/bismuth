// app/src/editor/diagramBlock.ts
//
// The ```mermaid and ```vega-lite embedded blocks: a closed fence is replaced by its drawing (Diagram).
// Structure mirrors buttonBlock.ts: a double-click on the diagram, or the caret moving into the
// fence, reveals the raw source with line numbers, and it collapses once the caret leaves.
// livePreview (blockRegions.ts) skips these fences so they are not ALSO rendered as code
// blocks. A read-only view (a chat message, a comment) never reveals the source.
import {
    Decoration,
    type DecorationSet,
    EditorView,
    WidgetType,
} from '@codemirror/view'
import {
    StateEffect,
    StateField,
    type EditorState,
    type Extension,
} from '@codemirror/state'
import Diagram from './Diagram'
import { locateBlockIndex } from './blockLocate'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'
import { codeLineNumberTheme, numberedLine } from './codeLineNumbers'
import { disposeSolid, mountSolid } from './solidWidget'
import { fenceRanges, type QueryRange } from './queryRanges'
import { DIAGRAM_LANGS, type DiagramLang } from './diagramInks'

export type DiagramRange = QueryRange & { lang: DiagramLang }

/** All closed diagram fences in the document, in order. A fresh array on every call. */
export function diagramRanges(state: EditorState): DiagramRange[] {
    const text = state.doc.toString()
    return DIAGRAM_LANGS.filter(lang => text.includes('```' + lang))
        .flatMap(lang => fenceRanges(state, lang).map(r => ({ ...r, lang })))
        .sort((a, b) => a.from - b.from)
}

const toggleSource = StateEffect.define<number>()

/** Indices of blocks currently revealed as raw source. Added by a double-click or the
 *  caret entering the fence; removed once the caret leaves it. */
const revealedField = StateField.define<Set<number>>({
    create: () => new Set(),
    update(value, tr) {
        let next = value
        for (const e of tr.effects) {
            if (e.is(toggleSource)) {
                next = new Set(next)
                if (next.has(e.value)) next.delete(e.value)
                else next.add(e.value)
            }
        }
        if (tr.selection || tr.docChanged) {
            const ranges = diagramRanges(tr.state)
            const head = tr.state.selection.main.head
            const kept = new Set<number>()
            next.forEach(i => {
                const r = ranges[i]
                if (r && head >= r.from && head <= r.to) kept.add(i)
            })
            // The caret moved strictly inside a collapsed fence (arrow keys): reveal it.
            if (tr.selection && !tr.docChanged && !tr.state.readOnly) {
                ranges.forEach((r, i) => {
                    if (head > r.from && head < r.to) kept.add(i)
                })
            }
            if (kept.size !== next.size || [...kept].some(i => !next.has(i)))
                next = kept
        }
        return next
    },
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
            effects: toggleSource.of(index),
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

const sourceLine = Decoration.line({ class: 'cm-diagramblock-body' })

function buildDecorations(state: EditorState): DecorationSet {
    const revealed = state.field(revealedField)
    const doc = state.doc
    const deco: ReturnType<Decoration['range']>[] = []
    diagramRanges(state).forEach((r, i) => {
        if (revealed.has(i)) {
            const openLine = doc.lineAt(r.from).number
            const closeLine = doc.lineAt(r.to).number
            for (let ln = openLine; ln <= closeLine; ln++) {
                const isBody = ln > openLine && ln < closeLine
                deco.push(
                    (isBody
                        ? numberedLine('cm-diagramblock-body', ln - openLine)
                        : sourceLine
                    ).range(doc.line(ln).from),
                )
            }
        } else {
            deco.push(
                Decoration.replace({
                    widget: new DiagramBlockWidget(r.lang, r.body),
                    block: true,
                }).range(r.from, r.to),
            )
        }
    })
    return Decoration.set(deco, true)
}

const diagramTheme = EditorView.theme({
    '.cm-diagramblock-body': {
        fontFamily: 'var(--ui-font-stack)',
        fontSize: 'var(--code-font-size)',
    },
    // Left inset = CodeMirror's .cm-line padding (6px), so the diagram starts on the text column.
    '.bismuth-diagram-block': { padding: '4px 0 4px 6px' },
})

// Clicks outside a revealed block collapse it (a click into the drawn widget moves no caret).
const collapseOnClickOutside = EditorView.domEventHandlers({
    mousedown(e, view) {
        const revealed = view.state.field(revealedField)
        if (!revealed.size) return false
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
        const ranges = diagramRanges(view.state)
        const toClose: number[] = []
        revealed.forEach(i => {
            const r = ranges[i]
            if (!r || pos == null || pos < r.from || pos > r.to) toClose.push(i)
        })
        if (toClose.length)
            view.dispatch({ effects: toClose.map(i => toggleSource.of(i)) })
        return false
    },
})

/** The diagram embedded-block extension. */
export function diagramBlock(): Extension {
    const decoField = StateField.define<DecorationSet>({
        create: state => buildDecorations(state),
        update(value, tr) {
            const revChanged =
                tr.startState.field(revealedField) !==
                tr.state.field(revealedField)
            if (tr.docChanged || revChanged) return buildDecorations(tr.state)
            return value.map(tr.changes)
        },
        provide: f => EditorView.decorations.from(f),
    })
    return [
        revealedField,
        collapseOnClickOutside,
        diagramTheme,
        codeLineNumberTheme,
        decoField,
    ]
}
