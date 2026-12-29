// app/src/editor/enterKeymap.test.ts
// The bismuth-owned Enter fallback (`continueOrderedList`) continues a numbered list whose
// parse tree doesn't nest it as an OrderedList, so the vanilla `insertNewlineContinueMarkup`
// declined (returned false) — e.g. a `1.`/`2.` block that Lezer folded into a bare paragraph
// with no list ancestor (indented under plain prose, or a run that doesn't start at 1). The
// fallback keys off the LINE'S OWN indent, so continuation works regardless of parse nesting.
// These mirror how Editor.tsx wires markdown notes (4-space indent unit, IndentedCode removed)
// and confirm the fallback fires ONLY after the vanilla command bows out — never double-inserting.
import { describe, expect, test } from 'bun:test'
import { EditorState, EditorSelection } from '@codemirror/state'
import {
    markdown,
    insertNewlineContinueMarkup,
} from '@codemirror/lang-markdown'
import { insertNewline } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { continueItemCode, continueOrderedList, continueMarkupOutsideMath } from './enterKeymap'

const exts = [
    markdown({ extensions: [{ remove: ['IndentedCode'] }] }),
    indentUnit.of('    '),
]

// Run a single command directly; returns [docAfter, caretPos, handled].
function run(doc: string, cursor: number, cmd: any): [string, number, boolean] {
    const state = EditorState.create({
        doc,
        extensions: exts,
        selection: EditorSelection.cursor(cursor),
    })
    let tr: any = null
    const handled: boolean =
        cmd({ state, dispatch: (t: any) => (tr = t) }) ?? false
    if (!tr) return [doc, cursor, handled]
    const next = state.update(tr).state
    return [next.doc.toString(), next.selection.main.head, handled]
}

// Mimic the enterKeymap ordering: try each command in turn, stop at the first that handles.
// Returns [docAfter, caretPos, indexOfHandler] (-1 if none handled).
function chain(doc: string, cursor: number): [string, number, number] {
    const cmds = [
        insertNewlineContinueMarkup,
        continueOrderedList,
        insertNewline,
    ]
    const state = EditorState.create({
        doc,
        extensions: exts,
        selection: EditorSelection.cursor(cursor),
    })
    for (let i = 0; i < cmds.length; i++) {
        let tr: any = null
        if (cmds[i]({ state, dispatch: (t: any) => (tr = t) } as any)) {
            const next = state.update(tr).state
            return [next.doc.toString(), next.selection.main.head, i]
        }
    }
    return [doc, cursor, -1]
}

const endOf = (doc: string, s: string) => doc.indexOf(s) + s.length

describe('continueOrderedList (numbered-list Enter fallback)', () => {
    // (a) The `1.`/`2.` sublist shape from the bug report: keyed off its own 4-space indent,
    // the fallback opens `    3. ` for it directly (whether or not the vanilla command also
    // could — the whole point is that it works regardless of parse nesting).
    test('Enter on `2. two` under a `- [ ] task` opens `    3. `', () => {
        const doc = ['- [ ] task', '    1. one', '    2. two'].join('\n')
        const [out, caret, handled] = run(
            doc,
            endOf(doc, '    2. two'),
            continueOrderedList,
        )
        expect(handled).toBe(true)
        expect(out).toBe(
            ['- [ ] task', '    1. one', '    2. two', '    3. '].join('\n'),
        )
        expect(caret).toBe(out.length) // caret sits right after the new `    3. ` marker
    })

    // The fallback is what actually RESCUES a numbered block that parsed as bare paragraph text
    // (no list ancestor) — here indented under plain prose, where the vanilla command declines.
    // In the keymap chain that means the fallback (index 1), not vanilla (index 0), fires.
    test('rescues a numbered block with no list ancestor (fallback fires in the chain)', () => {
        const doc = ['intro', '    1. one', '    2. two'].join('\n')
        const [out, , which] = chain(doc, endOf(doc, '    2. two'))
        expect(which).toBe(1) // vanilla declined; the bismuth fallback handled it
        expect(out).toBe(
            ['intro', '    1. one', '    2. two', '    3. '].join('\n'),
        )
    })

    // (b) A top-level ordered list still increments — handled by the VANILLA command, and the
    // fallback must not double-fire (the chain stops at index 0, exactly one `3. ` appears).
    test('top-level `1. a` / `2. b` increments via vanilla; fallback does not double-fire', () => {
        const doc = ['1. a', '2. b'].join('\n')
        const [out, , which] = chain(doc, endOf(doc, '2. b'))
        expect(which).toBe(0) // the vanilla command handled it — fallback never ran
        expect(out).toBe(['1. a', '2. b', '3. '].join('\n'))
        expect(out.match(/^3\. /gm)?.length).toBe(1) // exactly one new marker, no duplication
    })

    // (c) Enter on an EMPTY nested item ends the list: the marker (and its indent) is cleared.
    test('Enter on an empty nested `    2. ` clears/outdents the marker', () => {
        const doc = ['- [ ] task', '    1. one', '    2. '].join('\n')
        const [out, caret, handled] = run(
            doc,
            endOf(doc, '    2. '),
            continueOrderedList,
        )
        expect(handled).toBe(true)
        expect(out).toBe(['- [ ] task', '    1. one', ''].join('\n'))
        expect(out).not.toContain('3. ') // it ended the list, it did NOT open a `3. `
        expect(caret).toBe(out.lastIndexOf('\n') + 1) // caret at the start of the now-empty line
    })

    // (d) Inserting in the MIDDLE renumbers the following same-indent siblings.
    test('inserting mid-list bumps the following siblings', () => {
        const doc = [
            '- [ ] task',
            '    1. one',
            '    2. two',
            '    3. three',
        ].join('\n')
        const [out] = run(doc, endOf(doc, '    1. one'), continueOrderedList)
        expect(out).toBe(
            [
                '- [ ] task',
                '    1. one',
                '    2. ',
                '    3. two',
                '    4. three',
            ].join('\n'),
        )
    })

    // Renumbering stops at the first line that isn't a same-indent ordered item.
    test('renumber stops at a non-same-indent line', () => {
        const doc = [
            '    1. one',
            '    2. two',
            '- outside',
            '    5. later',
        ].join('\n')
        const [out] = run(doc, endOf(doc, '    1. one'), continueOrderedList)
        expect(out).toBe(
            [
                '    1. one',
                '    2. ',
                '    3. two',
                '- outside',
                '    5. later',
            ].join('\n'),
        )
    })

    // The fallback declines on non-ordered lines, so it never double-inserts with the plain
    // newline command that follows it in the keymap.
    test('returns false on a non-ordered line (bullet)', () => {
        const [, , handled] = run(
            '- a bullet',
            '- a bullet'.length,
            continueOrderedList,
        )
        expect(handled).toBe(false)
    })

    test('returns false on a plain paragraph', () => {
        const [, , handled] = run('just prose', 4, continueOrderedList)
        expect(handled).toBe(false)
    })

    // A numbered-looking line inside a ``` fenced code block is NOT a list — the fallback must decline
    // (the vanilla command declines in code too, so otherwise a stray `2. ` lands in the user's code).
    test('returns false on a numbered line inside a ``` code fence', () => {
        const doc = ['```', '1. not a list', '```'].join('\n')
        const [, , handled] = run(
            doc,
            endOf(doc, '1. not a list'),
            continueOrderedList,
        )
        expect(handled).toBe(false)
    })

    // Nor inside a `$$` math block (isInMathBlock guard), so `1. x + y` in display math is left alone.
    test('returns false on a numbered line inside a $$ math block', () => {
        const doc = ['$$', '1. x + y', '$$'].join('\n')
        const [, , handled] = run(
            doc,
            endOf(doc, '1. x + y'),
            continueOrderedList,
        )
        expect(handled).toBe(false)
    })

    // Caret before the number (inside the indent) → decline, don't hijack.
    test('returns false when the caret is before the marker', () => {
        const [, , handled] = run('    2. two', 2, continueOrderedList) // caret inside the indent
        expect(handled).toBe(false)
    })

    // A non-empty selection is never hijacked.
    test('returns false for a non-empty selection', () => {
        const state = EditorState.create({
            doc: '    2. two',
            extensions: exts,
            selection: EditorSelection.range(6, 9),
        })
        expect(continueOrderedList({ state, dispatch: () => {} } as any)).toBe(
            false,
        )
    })

    // A `)` delimiter is continued the same way as `.`.
    test('continues a `)`-delimited numbered sublist', () => {
        const doc = ['intro', '    1) one'].join('\n')
        const [out] = run(doc, endOf(doc, '    1) one'), continueOrderedList)
        expect(out).toBe(['intro', '    1) one', '    2) '].join('\n'))
    })

    // Splitting mid-content carries the trailing text down onto the new marker.
    test('mid-content Enter carries the tail onto the new item', () => {
        const doc = ['intro', '    1. onetwo'].join('\n')
        const [out] = run(doc, endOf(doc, '    1. one'), continueOrderedList) // caret between "one" and "two"
        expect(out).toBe(['intro', '    1. one', '    2. two'].join('\n'))
    })
})

// A `$$` display-math block written directly under a list item parses as lazy paragraph
// continuation INSIDE the ListItem, so vanilla `insertNewlineContinueMarkup` reads the closing
// `$$` line as an empty list line and DELETES it. `continueMarkupOutsideMath` declines inside a
// `$$` block so Enter falls through to a plain newline and the fences survive.
describe('Enter inside a $$ math block (closing $$ must survive)', () => {
    // The real keymap ordering, but with the guarded continue-markup command (as wired in enterKeymap).
    function chainGuarded(doc: string, cursor: number): string {
        const cmds = [
            continueMarkupOutsideMath,
            continueOrderedList,
            insertNewline,
        ]
        const state = EditorState.create({
            doc,
            extensions: exts,
            selection: EditorSelection.cursor(cursor),
        })
        for (const cmd of cmds) {
            let tr: any = null
            if (cmd({ state, dispatch: (t: any) => (tr = t) } as any))
                return state.update(tr).state.doc.toString()
        }
        return doc
    }
    const block = ['- item', '$$', 'E = mc^2', '$$'].join('\n')

    test('contrast: the UNGUARDED vanilla command deletes the closing $$ (the bug)', () => {
        const [outVanilla] = chain(block, block.length) // caret at end of closing $$
        expect((outVanilla.match(/\$\$/g) ?? []).length).toBe(1) // one fence was deleted
    })

    test('guarded: Enter after a $$ block under a list preserves BOTH fences', () => {
        const out = chainGuarded(block, block.length)
        expect((out.match(/\$\$/g) ?? []).length).toBe(2) // both fences intact
        expect(out).toBe(['- item', '$$', 'E = mc^2', '$$', ''].join('\n'))
    })

    test('guarded: Enter on the inner math line just inserts a newline (no list markup)', () => {
        const out = chainGuarded(
            block,
            block.indexOf('E = mc^2') + 'E = mc^2'.length,
        )
        expect((out.match(/\$\$/g) ?? []).length).toBe(2)
        expect(out).toBe(['- item', '$$', 'E = mc^2', '', '$$'].join('\n'))
    })
})

// Enter on a bullet opens the next bullet on the very next line, never after a blank line.
describe('continueMarkupOutsideMath keeps bullets tight', () => {
    const enter = (doc: string) => {
        const [out, caret, handled] = run(
            doc,
            doc.length,
            continueMarkupOutsideMath,
        )
        expect(handled).toBe(true)
        return out.slice(0, caret) + '|' + out.slice(caret)
    }

    test('a tight list continues on the next line', () => {
        expect(enter('- a\n- b')).toBe('- a\n- b\n- |')
    })

    test('an empty second bullet ends the list instead of moving down a line', () => {
        expect(enter('- a\n- ')).toBe('- a\n|')
    })

    test('an empty nested second bullet outdents instead of moving down a line', () => {
        expect(enter('- a\n    - b\n    - ')).toBe('- a\n    - b\n- |')
    })

    test('a list whose first items are blank-separated adds no blank line', () => {
        expect(enter('- a\n\n- b')).toBe('- a\n\n- b\n- |')
    })

    test('a nested loose list adds no blank line and keeps its indent', () => {
        expect(enter('- a\n    - x\n\n    - y')).toBe(
            '- a\n    - x\n\n    - y\n    - |',
        )
    })

    test('a loose numbered list still renumbers the items after the caret', () => {
        const doc = '1. a\n\n2. b\n3. c'
        const [out] = run(doc, '1. a\n\n2. b'.length, continueMarkupOutsideMath)
        expect(out).toBe('1. a\n\n2. b\n3. \n4. c')
    })

    test('a task bullet continues as an unchecked task', () => {
        expect(enter('- [x] a\n\n- [ ] b')).toBe('- [x] a\n\n- [ ] b\n- [ ] |')
    })

    test('a blockquote still continues', () => {
        expect(enter('> a')).toBe('> a\n> |')
    })

    // The stock command deletes the whitespace before the caret as it continues the list, so a
    // space typed at the end of an item vanished on Enter.
    test('a space typed at the end of a bullet stays when Enter continues the list', () => {
        expect(enter('- a ')).toBe('- a \n- |')
        expect(enter('- a  ')).toBe('- a  \n- |')
    })

    test('a space typed at the end of a task, a numbered item or a quote stays too', () => {
        expect(enter('- [ ] a ')).toBe('- [ ] a \n- [ ] |')
        expect(enter('1. a ')).toBe('1. a \n2. |')
        expect(enter('> a ')).toBe('> a \n> |')
    })

    test('a space before the caret mid-item stays and the rest rides down', () => {
        const doc = '- a b'
        const [out, caret] = run(doc, 4, continueMarkupOutsideMath)
        expect(out.slice(0, caret) + '|' + out.slice(caret)).toBe('- a \n- |b')
    })

    test('a loose list keeps the typed space and still adds no blank line', () => {
        expect(enter('- a\n\n- b ')).toBe('- a\n\n- b \n- |')
    })
})

// markdown()'s own keymap binds the stock Enter at the same Prec.high as enterKeymap and sits
// earlier in the extension tree, so an editor that mounts enterKeymap without
// `addKeymap: false` silently runs the stock command and its lists skip lines again.
describe('every editor that mounts enterKeymap turns off markdown()’s keymap', () => {
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    const { join } = require('node:path') as typeof import('node:path')
    for (const rel of ['cellEditorExtensions.ts', '../bases/CardEditor.tsx']) {
        test(rel, () => {
            const src = readFileSync(join(import.meta.dir, rel), 'utf8')
            expect(src).toContain('enterKeymap')
            for (const call of src.match(/markdown\(\{[\s\S]*?\}\),/g) ?? [])
                expect(call).toContain('addKeymap: false')
            expect(src).toMatch(/markdown\(\{/)
        })
    }
})

describe('continueItemCode (Enter in the code of a list item)', () => {
    test('code under the item text keeps its indent', () => {
        const enter = (doc: string) => run(doc, doc.length, continueItemCode)
        expect(enter('- a\n  ```js')).toEqual(['- a\n  ```js\n  ', 14, true])
        expect(enter('1. a\n\n   ```\n     x')[0]).toBe('1. a\n\n   ```\n     x\n     ')
        expect(enter('-\ta\n\t```')[0]).toBe('-\ta\n\t```\n\t')
        expect(enter('- a\n  ```\n  x\n  ```')[2]).toBe(false)
        expect(enter('- a\n  ```\nb')[2]).toBe(false)
        expect(enter('a\n  ```')[2]).toBe(false)
    })
    test('after the opening fence, the new line starts under the item text', () => {
        const doc = '10. ```js'
        expect(run(doc, doc.length, continueItemCode)).toEqual(['10. ```js\n    ', 14, true])
    })

    test('in the code, the new line keeps the indent of its line', () => {
        const doc = '- ```\n    a\n  ```'
        expect(run(doc, endOf(doc, '    a'), continueItemCode)[0]).toBe('- ```\n    a\n    \n  ```')
    })

    test('a tab in the indent of the code stays a tab', () => {
        const doc = '- ```make\n  \tcc\n  ```'
        expect(run(doc, endOf(doc, 'cc'), continueItemCode)[0]).toBe('- ```make\n  \tcc\n  \t\n  ```')
    })

    test('on the closing fence, before the fence, and in any other code it declines', () => {
        const doc = '- ```\n  a\n  ```'
        expect(run(doc, doc.length, continueItemCode)[2]).toBe(false)
        expect(run(doc, 0, continueItemCode)[2]).toBe(false)
        expect(run('```\na\n```', 5, continueItemCode)[2]).toBe(false)
    })
})
