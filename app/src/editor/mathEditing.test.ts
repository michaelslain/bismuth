import { describe, expect, test } from 'bun:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { insertBracket } from '@codemirror/autocomplete'
import katex from 'katex'
import { findInlineMath } from './inlineMath'
import { mathField, scanMultilineInlineMath } from './mathBlock'
import { mathAt, mathInside } from './mathAt'
import { autoCloseBrackets, typePrice } from './autoCloseBrackets'
import { fieldStops } from './mathFields'
import { MATH_COMMANDS, splitInsert } from './mathCommands'
import { matchMathCommand } from './mathComplete'
import { offsetOfGlyph, sourceGlyphs } from './mathClick'
import { closeMathBlock } from './mathBlockTyping'
import { mathErrorText } from './mathError'
import { mathBeside, startsMath } from './mathEntry'
import {
    closeOpenMathSpec,
    openMath,
    openMathField,
    openTex,
    setOpenMath,
    takesLines,
    writeOpenMathSpec,
} from './openMath'
import { withoutDollars } from './latexInput'

/** A document with its caret written as `‸`. */
function at(marked: string) {
    const caret = marked.indexOf('‸')
    const doc = marked.replace('‸', '')
    const state = EditorState.create({
        doc,
        selection: EditorSelection.cursor(caret),
        extensions: [markdown(), mathField, autoCloseBrackets],
    })
    return { doc, caret, state }
}

describe('math stays math while it is being typed', () => {
    const inners = (marked: string) => {
        const { doc, caret } = at(marked)
        return findInlineMath(doc, caret).map(s => s.inner)
    }
    test('a space before the closing $, at the caret', () => {
        expect(inners('so $x + ‸$ ok')).toEqual(['x + '])
        expect(inners('so $x + ‸$.')).toEqual(['x + '])
        expect(inners('so $‸ + y$ ok')).toEqual([' + y'])
    })
    test('the same text with the caret elsewhere is not math', () => {
        expect(inners('‸so $x + $ ok')).toEqual([])
        expect(findInlineMath('so $x + $ ok')).toEqual([])
    })
    test('a backslash just typed against the closing $', () => {
        expect(inners('so $a \\‸$ ok')).toEqual(['a \\'])
        expect(findInlineMath('so $a \\$ ok')).toEqual([])
    })
    test('prices stay text wherever the caret is', () => {
        for (const text of ['costs $5 and $10 total', 'had $5 and $x$ too', 'a $ 5 or $6'])
            for (let i = 0; i <= text.length; i++)
                expect(findInlineMath(text, i).filter(s => s.inner.includes('5'))).toEqual([])
    })
    test('a half-typed formula does not reach for a $ on a later line', () => {
        const { doc, caret } = at('so $x + ‸$.\nand y$ here')
        expect(scanMultilineInlineMath(doc, caret)).toEqual([])
    })
})

describe('mathAt', () => {
    const read = (marked: string) => {
        const { state, caret } = at(marked)
        const m = mathInside(state, caret)
        return m && state.sliceDoc(m.innerFrom, m.innerTo)
    }
    test('inline, one-line display, block and wrapped math', () => {
        expect(read('a $x‸^2$ b')).toBe('x^2')
        expect(read('a $$x‸^2$$ b')).toBe('x^2')
        expect(read('$$\nx‸^2\n+ y\n$$')).toBe('x^2\n+ y')
        expect(read('a $x +\ny‸ z$ b')).toBe('x +\ny z')
        expect(read('a $‸$ b')).toBe('')
    })
    test('prose, code and fences are not math', () => {
        expect(read('a‸ $x$')).toBeNull()
        expect(read('`$x‸$`')).toBeNull()
        expect(read('```\n$x‸$\n```')).toBeNull()
        expect(read('$$‸\nx\n$$')).toBeNull()
    })
    test('a caret at either edge touches the formula without being inside it', () => {
        for (const marked of ['a ‸$x$ b', 'a $x$‸ b']) {
            const { state, caret } = at(marked)
            expect(mathAt(state, caret)?.from).toBe(2)
            expect(mathInside(state, caret)).toBeNull()
        }
    })
})

describe('what opens the LaTeX box', () => {
    const starts = (marked: string, ch: string) => {
        const { state, caret } = at(marked)
        return !!startsMath(state, caret, ch)
    }
    test('a letter or a command after a fresh $', () => {
        expect(starts('a $‸$', 'x')).toBe(true)
        expect(starts('a $‸$', '\\')).toBe(true)
        expect(starts('a $2‸$', 'x')).toBe(true)
        expect(starts('a $2‸$', '+')).toBe(true)
    })
    test('a price stays text', () => {
        for (const ch of ['5', ' ', '.', '$']) expect(starts('a $‸$', ch)).toBe(false)
        for (const ch of ['k', 'M', '-', '/', ' ', '0']) expect(starts('a $5‸$', ch)).toBe(false)
        expect(starts('a 5‸', 'x')).toBe(false)
    })
    test('an arrow key only from the formula’s own edge', () => {
        const beside = (marked: string, dir: 1 | -1) => !!mathBeside(at(marked).state, dir)
        expect(beside('a ‸$x$ b', 1)).toBe(true)
        expect(beside('a ‸$x$ b', -1)).toBe(false)
        expect(beside('a $x$‸ b', -1)).toBe(true)
        expect(beside('a $x$ ‸b', -1)).toBe(false)
    })
})

describe('the open formula', () => {
    const opened = (doc: string, from: number, to: number) =>
        EditorState.create({ doc, extensions: [openMathField] }).update({
            effects: setOpenMath.of({ id: 1, from, to, delim: 1, at: 0 }),
        }).state
    test('follows edits before it and inside it', () => {
        let state = opened('a $x$ b', 2, 5)
        state = state.update({ changes: { from: 0, insert: 'so ' } }).state
        state = state.update({ changes: { from: 6, to: 7, insert: 'y+1' } }).state
        expect(openTex(state, openMath(state)!)).toBe('y+1')
    })
    test('an emptied formula reads as empty', () => {
        const state = opened('a $ $ b', 2, 5)
        expect(openTex(state, openMath(state)!)).toBe('')
    })
    test('closes when something else takes a $ away', () => {
        const state = opened('a $x$ b', 2, 5).update({ changes: { from: 2, to: 3 } }).state
        expect(openMath(state)).toBeNull()
    })
    test('a wrapped formula is not drawn twice', () => {
        const doc = 'a $x +\ny$ b'
        const base = EditorState.create({ doc, extensions: [openMathField, mathField] })
        expect(base.field(mathField).decos.size).toBe(1)
        const state = base.update({
            effects: setOpenMath.of({ id: 1, from: 2, to: 9, delim: 1, at: 0 }),
        }).state
        expect(state.field(mathField).decos.size).toBe(0)
    })
})

describe('a display formula over several lines', () => {
    const opened = (doc: string) => {
        const from = doc.indexOf('$$')
        const to = doc.lastIndexOf('$$') + 2
        return EditorState.create({ doc, extensions: [openMathField, mathField] }).update({
            effects: setOpenMath.of({ id: 1, from, to, delim: 2, at: 0 }),
        }).state
    }
    const write = (state: EditorState, tex: string) =>
        state.update(writeOpenMathSpec(state, 1, tex)!).state
    const close = (state: EditorState, side: 'before' | 'after' = 'after') =>
        state.update(closeOpenMathSpec(state, 1, side)!).state

    test('a second line makes it a block on lines of its own', () => {
        let state = write(opened('$$a = b$$'), 'a &= b \\\\\n  &= c')
        expect(state.doc.toString()).toBe('$$\na &= b \\\\\n  &= c\n$$')
        expect(openTex(state, openMath(state)!)).toBe('a &= b \\\\\n  &= c')
        state = close(state)
        expect(state.doc.toString()).toBe('$$\na &= b \\\\\n  &= c\n$$\n')
        expect(state.field(mathField).blocks).toHaveLength(1)
    })
    test('prose beside it moves off its lines', () => {
        const state = write(opened('so $$x$$ then'), 'x\ny')
        expect(state.doc.toString()).toBe('so \n$$\nx\ny\n$$\n then')
        expect(openTex(state, openMath(state)!)).toBe('x\ny')
    })
    test('stays a block when it is back to one line', () => {
        let state = write(write(opened('$$x$$'), 'x\n'), 'x')
        expect(state.doc.toString()).toBe('$$\nx\n$$')
        state = close(state)
        expect(state.doc.toString()).toBe('$$\nx\n$$\n')
    })
    test('blank end lines go on closing, and an emptied block is removed', () => {
        expect(close(write(opened('$$x$$'), 'x\n\n')).doc.toString()).toBe('$$\nx\n$$\n')
        expect(close(write(write(opened('$$x$$'), 'x\ny'), '')).doc.toString()).toBe('')
    })
    test('closing puts the caret beside the block, off its fences, so it shows typeset', () => {
        const done = close(write(opened('a\n$$x$$\nb'), 'x\ny'))
        expect(done.doc.toString()).toBe('a\n$$\nx\ny\n$$\nb')
        expect(done.selection.main.head).toBe(done.doc.toString().indexOf('b'))
        expect(done.field(mathField).decos.size).toBeGreaterThan(0)
        const before = close(write(opened('a\n$$x$$\nb'), 'x\ny'), 'before')
        expect(before.selection.main.head).toBe(1)
    })
    test('emptying a block split out of a sentence joins the sentence again', () => {
        const state = close(write(write(opened('so $$x$$ then'), 'x\ny'), ''))
        expect(state.doc.toString()).toBe('so  then')
    })
    test('a formula in a list, quote or table keeps to one line', () => {
        for (const doc of ['> $$x$$', '- see $$x$$ here', '1. $$x$$', '    $$x$$', '| $$x$$ |']) {
            const state = opened(doc)
            expect(takesLines(state, openMath(state)!)).toBe(false)
        }
        expect(takesLines(opened('so $$x$$ then'), openMath(opened('so $$x$$ then'))!)).toBe(true)
        const state = write(opened('> $$x$$'), 'x\ny')
        expect(state.doc.toString()).toBe('> $$x\ny$$')
    })
    test('the open block is drawn once, by the box', () => {
        const state = write(opened('$$x$$'), 'x\ny')
        expect(state.field(mathField).decos.size).toBe(0)
    })
    test('inline math stays on one line', () => {
        const state = EditorState.create({ doc: 'a $x$ b', extensions: [openMathField] }).update({
            effects: setOpenMath.of({ id: 1, from: 2, to: 5, delim: 1, at: 0 }),
        }).state
        expect(write(state, 'x y').doc.toString()).toBe('a $x y$ b')
    })
})

test('pasted LaTeX keeps its lines in a display formula', () => {
    expect(withoutDollars('$$\na \\\\\nb\n$$', true)).toBe('a \\\\\nb')
})

test('pasted LaTeX loses its dollars, not an escaped one', () => {
    expect(withoutDollars('$x^2$')).toBe('x^2')
    expect(withoutDollars('$$\nx\n$$')).toBe(' x ')
    expect(withoutDollars('\\$5 + x')).toBe('\\$5 + x')
})

describe('Enter after an opening $$', () => {
    const enter = (marked: string) => {
        const { state } = at(marked)
        let next = state
        const ran = closeMathBlock({ state, dispatch: (tr: any) => (next = tr.state) } as any)
        const head = next.selection.main.head
        return ran ? `${next.sliceDoc(0, head)}‸${next.sliceDoc(head)}` : null
    }
    test('adds the closing $$, at the same indent', () => {
        expect(enter('a\n$$‸')).toBe('a\n$$\n‸\n$$')
        expect(enter('- a\n  $$‸')).toBe('- a\n  $$\n  ‸\n  $$')
    })
    test('a block further down is not its closer', () => {
        expect(enter('$$‸\n\n$$\nx\n$$')).toBe('$$\n‸\n$$\n\n$$\nx\n$$')
    })
    test('leaves a paired $$, and one in code, alone', () => {
        expect(enter('$$‸\nx\n$$')).toBeNull()
        expect(enter('$$\nx\n$$‸')).toBeNull()
        expect(enter('```\n$$‸\n```')).toBeNull()
    })
})

describe('brackets', () => {
    const type = (marked: string, ch: string) => {
        const { state } = at(marked)
        const tr = insertBracket(state, ch)
        const next = tr ? tr.state : state.update(state.replaceSelection(ch)).state
        const head = next.selection.main.head
        return `${next.sliceDoc(0, head)}‸${next.sliceDoc(head)}`
    }
    test('close before the closing $', () => {
        expect(type('$\\frac‸$', '{')).toBe('$\\frac{‸}$')
        expect(type('$f‸$', '(')).toBe('$f(‸)$')
        expect(type('$‸$', '(')).toBe('$(‸)$')
    })
    test('an escaped brace and a prime stay single', () => {
        expect(type('$x + \\‸$', '{')).toBe('$x + \\{‸$')
        expect(type("$f(x)‸$", "'")).toBe("$f(x)'‸$")
    })
    test('prose keeps its pairs, and leaves a bracket before math open', () => {
        expect(type('a ‸', '(')).toBe('a (‸)')
        expect(type('a ‸', '$')).toBe('a $‸$')
        expect(type('a ‸$x$', '(')).toBe('a (‸$x$')
    })
})

describe('a price typed after $ stays text', () => {
    /** Types `keys` one by one as the editor would: `$` through bracket pairing, a price
     *  character through typePrice, anything else as plain input. */
    const typeAll = (marked: string, keys: string) => {
        let { state } = at(marked)
        for (const ch of keys) {
            const spec = ch === '$' ? insertBracket(state, ch) : typePrice(state, ch)
            state = spec
                ? 'state' in spec ? spec.state : state.update(spec).state
                : state.update(state.replaceSelection(ch)).state
        }
        const head = state.selection.main.head
        return { doc: state.doc.toString(), marked: `${state.sliceDoc(0, head)}‸${state.sliceDoc(head)}` }
    }
    test('the paired $ goes when a price starts', () => {
        expect(typeAll('it costs ‸', '$5 for lunch').marked).toBe('it costs $5 for lunch‸')
        expect(typeAll('‸', '$5 and $10 total').marked).toBe('$5 and $10 total‸')
        expect(typeAll('a ‸', '$.50').marked).toBe('a $.50‸')
        expect(typeAll('a ‸', '$ 5').marked).toBe('a $ 5‸')
    })
    test('no math in typed prices, wherever the caret stops', () => {
        for (const text of ['it costs $5 for lunch', '$5 and $10 total', 'paid $12.50, then $3'])
            for (let n = 1; n <= text.length; n++) {
                const { doc } = typeAll('‸', text.slice(0, n))
                expect(findInlineMath(doc)).toEqual([])
                expect(findInlineMath(doc, doc.length)).toEqual([])
            }
    })
    test('math still pairs and still closes', () => {
        expect(typeAll('a ‸', '$x').marked).toBe('a $x‸$')
        expect(typeAll('a ‸', '$$').marked).toBe('a $$‸')
        expect(findInlineMath(typeAll('a ‸', '$2x$').doc).map(s => s.inner)).toEqual(['2x'])
    })
    test('only a fresh, empty pair loses its $', () => {
        expect(typePrice(at('a $x‸$').state, '5')).toBeNull()
        expect(typePrice(at('a \\$‸$').state, '5')).toBeNull()
        expect(typePrice(at('a $$‸$$').state, '5')).toBeNull()
        expect(typePrice(at('a $‸$').state, 'x')).toBeNull()
    })
})

describe('fieldStops', () => {
    const marked = (tex: string) => {
        let out = tex
        for (const s of fieldStops(tex).reverse()) out = `${out.slice(0, s)}‸${out.slice(s)}`
        return out
    }
    test('each group, then past the last', () => {
        expect(marked('\\frac{a}{b} + c')).toBe('\\frac{‸a}{‸b}‸ + c')
        expect(marked('\\sum_{i}^{n} x')).toBe('\\sum_{‸i}^{‸n}‸ x')
    })
    test('matrix cells, not the environment name', () => {
        expect(marked('\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}')).toBe(
            '\\begin{bmatrix} ‸a & ‸b \\\\ ‸c & ‸d \\end{bmatrix}',
        )
    })
    test('an escaped brace is not a group', () => {
        expect(marked('\\{ a \\}')).toBe('\\{ a \\}')
    })
})

describe('commands', () => {
    test('every command typesets', () => {
        const broken = MATH_COMMANDS.filter(c => {
            try {
                katex.renderToString(splitInsert(c).text, { strict: false })
                return false
            } catch {
                return true
            }
        })
        expect(broken.map(c => c.name)).toEqual([])
    })
    test('no name is listed twice', () => {
        const names = MATH_COMMANDS.map(c => c.name)
        expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([])
    })
    test('a line break is not the start of a command', () => {
        expect(matchMathCommand('a + \\al')).toEqual({ from: 4 })
        expect(matchMathCommand('a \\\\al')).toBeNull()
        expect(matchMathCommand('a \\\\\\al')).toEqual({ from: 4 })
        expect(matchMathCommand('al')).toBeNull()
    })
})

describe('a click finds the symbol in the source', () => {
    const draws = (c: string) => ({ '\\alpha': 'α', '\\lim': 'lim' })[c] ?? ''
    const find = (tex: string, drawn: string, index: number, after = false) =>
        offsetOfGlyph([...drawn], index, sourceGlyphs(tex, draws), after)
    test('repeats are counted', () => {
        expect(find('x - x_j', 'x−xj', 2)).toBe(4)
        expect(find('x - x_j', 'x−xj', 1)).toBe(2)
    })
    test('a command is entered at its edge', () => {
        expect(find('\\frac{a}{\\alpha}', 'aα', 1)).toBe(9)
        expect(find('\\frac{a}{\\alpha}', 'aα', 1, true)).toBe(15)
        expect(find('\\lim x', 'limx', 2)).toBe(0)
    })
    test('a glyph the source never wrote', () => {
        expect(find('\\sqrt{a}', '√a', 0)).toBeNull()
    })
})

test('parse errors read in plain words', () => {
    expect(mathErrorText('Undefined control sequence: \\foo')).toBe('no command \\foo')
    expect(mathErrorText("Unexpected end of input in a macro argument, expected '}'")).toBe('missing }')
    expect(mathErrorText("Expected '\\right', got 'EOF'")).toBe('missing \\right')
    expect(mathErrorText("Expected 'EOF', got '#'")).toBe('unexpected #')
    expect(mathErrorText('Double superscript')).toBe('double superscript')
})
