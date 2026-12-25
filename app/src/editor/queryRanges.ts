// app/src/editor/queryRanges.ts
// Pure ```query fence-range finder, extracted out of queryBlock.ts so it can be imported by a
// headless-tested .ts module. queryBlock.ts transitively imports `../bases/BaseView` (a Solid
// component), which bun's test transform can't compile outside a .tsx or a dynamic import — the
// same trap cellEditorExtensions.ts documents for `livePreview`. queryBuilderEdit.ts needs this
// finder to stay pure and unit-tested (TransactionSpec math, no Solid, no DOM), so the finder
// itself lives here; queryBlock.ts re-exports it for its own callers (reveal(), buildDecorations()).
import type { EditorState } from '@codemirror/state'
import { outsideColumns } from './columnsDoc'
import { scanFences } from './fences'

// One embedded-block fence kind per `lang` (query, graph).
const QUERY_FENCE = 'query'

export interface QueryRange {
    from: number
    to: number
    bodyFrom: number
    body: string
}

/** All closed ```<lang> fences in the document, in order. One nested inside a longer fence is that
 *  fence's text. Allocates a FRESH array of fresh objects on every call: never compare results
 *  across two calls by identity. */
export function fenceRanges(state: EditorState, lang: string, emptyToo = false): QueryRange[] {
    const doc = outsideColumns(state.doc)
    const opener = '```' + lang
    const out: QueryRange[] = []
    for (const fence of scanFences(doc)) {
        // Closed, with at least one line between the fences unless the block means something empty.
        if (fence.close > doc.lines) continue
        const empty = fence.close === fence.open + 1
        if (empty && !emptyToo) continue
        const open = doc.line(fence.open)
        if (open.text.trimEnd() !== opener) continue
        const close = doc.line(fence.close)
        const bodyFrom = open.to + 1
        out.push({
            from: open.from,
            to: close.from + close.text.trimEnd().length,
            bodyFrom,
            body: empty ? '' : doc.sliceString(bodyFrom, close.from - 1),
        })
    }
    return out
}

/** All ```query fences in the document, in order. */
export function queryRanges(state: EditorState): QueryRange[] {
    return fenceRanges(state, QUERY_FENCE)
}
