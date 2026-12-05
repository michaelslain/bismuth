// app/src/editor/mermaidBlock.ts
//
// The ```mermaid embedded block: a closed fence is replaced by its drawn diagram (MermaidDiagram).
// Structure mirrors buttonBlock.ts: a double-click on the diagram, or the caret moving into the
// fence, reveals the raw source with line numbers, and it collapses once the caret leaves.
// livePreview (blockRegions.ts) skips `mermaid` fences so they are not ALSO rendered as code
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
import MermaidDiagram from './MermaidDiagram'
import { locateBlockIndex } from './blockLocate'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'
import { codeLineNumberTheme, numberedLine } from './codeLineNumbers'
import { disposeSolid, mountSolid } from './solidWidget'
import { fenceRanges, type QueryRange } from './queryRanges'
import { MERMAID_FENCE_LANG } from './mermaidTheme'

/** All closed ```mermaid fences in the document, in order. A fresh array on every call. */
export function mermaidRanges(state: EditorState): QueryRange[] {
    if (state.doc.toString().indexOf(MERMAID_FENCE_LANG) === -1) return []
    return fenceRanges(state, MERMAID_FENCE_LANG)
}

const toggleMermaidSource = StateEffect.define<number>()

/** Indices of mermaid blocks currently revealed as raw source. Added by a double-click or the
 *  caret entering the fence; removed once the caret leaves it. */
const revealedField = StateField.define<Set<number>>({
    create: () => new Set(),
    update(value, tr) {
        let next = value
        for (const e of tr.effects) {
            if (e.is(toggleMermaidSource)) {
                next = new Set(next)
                if (next.has(e.value)) next.delete(e.value)
                else next.add(e.value)
            }
        }
        if (tr.selection || tr.docChanged) {
            const ranges = mermaidRanges(tr.state)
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

class MermaidBlockWidget extends WidgetType {
    private view?: EditorView
    private dom?: HTMLElement

    constructor(readonly source: string) {
        super()
    }

    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey('mermaid', this.source))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: MermaidBlockWidget): boolean {
        return other.source === this.source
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
        const ranges = mermaidRanges(view.state)
        const index = locateBlockIndex(ranges, pos)
        const range = ranges[index]
        if (!range) return
        view.dispatch({
            effects: toggleMermaidSource.of(index),
            selection: { anchor: range.bodyFrom },
        })
        view.focus()
    }

    toDOM(view: EditorView): HTMLElement {
        this.view = view
        const container = document.createElement('div')
        container.className = 'bismuth-mermaid-block'
        container.dataset.mermaidBlock = ''
        this.dom = container
        container.addEventListener('dblclick', this.reveal)
        const source = this.source
        mountSolid(container, () =>
            MermaidDiagram({ source, onDrawn: () => view.requestMeasure() }),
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

const sourceLine = Decoration.line({ class: 'cm-mermaidblock-body' })

function buildDecorations(state: EditorState): DecorationSet {
    const revealed = state.field(revealedField)
    const doc = state.doc
    const deco: ReturnType<Decoration['range']>[] = []
    mermaidRanges(state).forEach((r, i) => {
        if (revealed.has(i)) {
            const openLine = doc.lineAt(r.from).number
            const closeLine = doc.lineAt(r.to).number
            for (let ln = openLine; ln <= closeLine; ln++) {
                const isBody = ln > openLine && ln < closeLine
                deco.push(
                    (isBody
                        ? numberedLine('cm-mermaidblock-body', ln - openLine)
                        : sourceLine
                    ).range(doc.line(ln).from),
                )
            }
        } else {
            deco.push(
                Decoration.replace({
                    widget: new MermaidBlockWidget(r.body),
                    block: true,
                }).range(r.from, r.to),
            )
        }
    })
    return Decoration.set(deco, true)
}

const mermaidTheme = EditorView.theme({
    '.cm-mermaidblock-body': {
        fontFamily: 'var(--ui-font-stack)',
        fontSize: 'var(--code-font-size)',
    },
    // Left inset = CodeMirror's .cm-line padding (6px), so the diagram starts on the text column.
    '.bismuth-mermaid-block': { padding: '4px 0 4px 6px' },
})

// Clicks outside a revealed block collapse it (a click into the drawn widget moves no caret).
const collapseOnClickOutside = EditorView.domEventHandlers({
    mousedown(e, view) {
        const revealed = view.state.field(revealedField)
        if (!revealed.size) return false
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
        const ranges = mermaidRanges(view.state)
        const toClose: number[] = []
        revealed.forEach(i => {
            const r = ranges[i]
            if (!r || pos == null || pos < r.from || pos > r.to) toClose.push(i)
        })
        if (toClose.length)
            view.dispatch({ effects: toClose.map(i => toggleMermaidSource.of(i)) })
        return false
    },
})

/** The ```mermaid embedded-block extension. */
export function mermaidBlock(): Extension {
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
        mermaidTheme,
        codeLineNumberTheme,
        decoField,
    ]
}
