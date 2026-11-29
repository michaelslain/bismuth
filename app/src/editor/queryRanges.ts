// app/src/editor/queryRanges.ts
// Pure ```query fence-range finder, extracted out of queryBlock.ts so it can be imported by a
// headless-tested .ts module. queryBlock.ts transitively imports `../bases/BaseView` (a Solid
// component), which bun's test transform can't compile outside a .tsx or a dynamic import — the
// same trap cellEditorExtensions.ts documents for `livePreview`. queryBuilderEdit.ts needs this
// finder to stay pure and unit-tested (TransactionSpec math, no Solid, no DOM), so the finder
// itself lives here; queryBlock.ts re-exports it for its own callers (reveal(), buildDecorations()).
import type { EditorState } from '@codemirror/state'

// One embedded-block fence kind per `lang` (query, graph). The regex is built once per lang.
const QUERY_FENCE = 'query'

export interface QueryRange {
    from: number
    to: number
    bodyFrom: number
    body: string
}

const fenceRegexes = new Map<string, RegExp>()

/** All ```<lang> fences in the document, in order. Allocates a FRESH array of fresh objects
 *  on every call: never compare results across two calls by identity. */
export function fenceRanges(state: EditorState, lang: string): QueryRange[] {
    let re = fenceRegexes.get(lang)
    if (!re) {
        re = new RegExp('^```' + lang + '[ \\t]*\\n([\\s\\S]*?)\\n```', 'gm')
        fenceRegexes.set(lang, re)
    }
    const text = state.doc.toString()
    const out: QueryRange[] = []
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
        const from = m.index
        const bodyFrom = from + m[0].indexOf('\n') + 1 // first char after the fence line
        out.push({ from, to: from + m[0].length, bodyFrom, body: m[1] })
    }
    return out
}

/** All ```query fences in the document, in order. */
export function queryRanges(state: EditorState): QueryRange[] {
    return fenceRanges(state, QUERY_FENCE)
}
