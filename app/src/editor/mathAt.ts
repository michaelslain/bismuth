// app/src/editor/mathAt.ts
// "Which formula is the caret in?", for everything that acts on math being edited: the LaTeX
// box, `\` completion, bracket pairing and the Tab fields.
import { Facet, type EditorState } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { findInlineMath } from './inlineMath'
import { mathField } from './mathBlock'
import { BLOCK_MATH_RE } from './livePreview/patterns'

export type MathAt = {
    /** The whole formula, delimiters included. */
    from: number
    to: number
    /** The LaTeX between the delimiters. */
    innerFrom: number
    innerTo: number
    display: boolean
    /** A `$$` block on lines of its own, as opposed to math inside a line of prose. */
    block: boolean
}

/** An editor whose whole document is one formula's LaTeX, with no delimiters. */
export const wholeDocIsMath = Facet.define<boolean, boolean>({ combine: v => v.some(Boolean) })

const CODE_NODES = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText'])

function inCode(state: EditorState, pos: number): boolean {
    let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null =
        syntaxTree(state).resolveInner(pos, -1)
    for (; node; node = node.parent) if (CODE_NODES.has(node.name)) return true
    return false
}

/** The formula `pos` is in or touching, or null. Reads half-typed math the way the live preview
 *  draws it. */
export function mathAt(state: EditorState, pos: number): MathAt | null {
    if (state.facet(wholeDocIsMath)) {
        const to = state.doc.length
        return { from: 0, to, innerFrom: 0, innerTo: to, display: false, block: false }
    }
    const found = findMath(state, pos)
    return found && !inCode(state, pos) ? found : null
}

function findMath(state: EditorState, pos: number): MathAt | null {
    const touches = (s: { from: number; to: number }) => pos >= s.from && pos <= s.to
    const field = state.field(mathField, false)
    const block = field?.blocks.find(touches)
    if (block) {
        const first = state.doc.lineAt(block.from)
        const last = state.doc.lineAt(block.to)
        const innerFrom = Math.min(first.to + 1, last.from)
        return {
            ...block,
            innerFrom,
            innerTo: Math.max(innerFrom, last.from - 1),
            display: true,
            block: true,
        }
    }
    const wrapped = field?.spans.find(touches)
    if (wrapped) return inline(wrapped.from, wrapped.to, 1)

    const line = state.doc.lineAt(pos)
    const caret = pos - line.from
    for (const m of line.text.matchAll(BLOCK_MATH_RE)) {
        const from = line.from + m.index
        if (touches({ from, to: from + m[0].length }))
            return inline(from, from + m[0].length, 2)
    }
    const m = findInlineMath(line.text, caret).find(s => caret >= s.from && caret <= s.to)
    return m ? inline(line.from + m.from, line.from + m.to, 1) : null
}

const inline = (from: number, to: number, delim: 1 | 2): MathAt => ({
    from,
    to,
    innerFrom: from + delim,
    innerTo: to - delim,
    display: delim === 2,
    block: false,
})

/** The formula `pos` is inside of, between its delimiters: where typing edits LaTeX. The empty pair
 *  a typed `$` leaves (`$|$`) counts, though it is not yet a formula to draw. */
export function mathInside(state: EditorState, pos: number): MathAt | null {
    const math = mathAt(state, pos)
    if (math) return pos >= math.innerFrom && pos <= math.innerTo ? math : null
    const around = state.sliceDoc(Math.max(0, pos - 2), pos + 2)
    const lead = pos - Math.max(0, pos - 2)
    const empty =
        around[lead - 1] === '$' &&
        around[lead] === '$' &&
        !/[$\\]/.test(around[lead - 2] ?? '') &&
        around[lead + 1] !== '$'
    return empty && !inCode(state, pos) ? inline(pos - 1, pos + 1, 1) : null
}
