import { describe, expect, test } from 'bun:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { itemCodePaste } from './itemCodePaste'

/** `|` is the caret, before and after. */
function paste(marked: string, text: string, userEvent = 'input.paste') {
    const at = marked.indexOf('|')
    let state = EditorState.create({
        doc: marked.replace('|', ''),
        selection: EditorSelection.cursor(at),
        extensions: [history(), itemCodePaste],
    })
    state = state.update(state.replaceSelection(text), { userEvent }).state
    const { head } = state.selection.main
    const doc = state.doc.toString()
    const undone = () => {
        undo({ state, dispatch: tr => (state = tr.state) })
        return state.doc.toString()
    }
    return { text: `${doc.slice(0, head)}|${doc.slice(head)}`, undone }
}

describe('pasting into the code of a list item', () => {
    test('every line goes in under the item text', () => {
        const p = paste('- a\n  ```js\n  |\n  ```\n- b', 'if (x) {\n    y()\n\n}')
        expect(p.text).toBe('- a\n  ```js\n  if (x) {\n      y()\n\n  }|\n  ```\n- b')
        expect(p.undone()).toBe('- a\n  ```js\n  \n  ```\n- b')
        expect(paste('1. ```\n   |\n   ```', 'a\nb').text).toBe('1. ```\n   a\n   b|\n   ```')
        expect(paste('1. ```|', '\na\nb').text).toBe('1. ```\n   a\n   b|')
    })

    test('lines that already stand under it stay', () => {
        expect(paste('- a\n  ```\n  |\n  ```', 'x\n  y\n    z').text).toBe('- a\n  ```\n  x\n  y\n    z|\n  ```')
    })

    test('what is behind the caret keeps its place under the item', () => {
        expect(paste('- a\n  ```\n  |x\n  ```', 'a\nb\n').text).toBe('- a\n  ```\n  a\n  b\n  |x\n  ```')
    })

    test('a paste at the start of a line of code', () => {
        expect(paste('- a\n  ```\n|  x\n  ```', 'foo\n').text).toBe('- a\n  ```\n  foo\n|  x\n  ```')
        expect(paste('- a\n  ```\n|  x\n  ```', 'foo\nbar\n').text).toBe('- a\n  ```\n  foo\n  bar\n|  x\n  ```')
        expect(paste('- a\n  ```\n|\n  ```', 'foo').text).toBe('- a\n  ```\n  foo|\n  ```')
        expect(paste('- a\n  ```\n |\n  ```', 'a\nb').text).toBe('- a\n  ```\n  a\n  b|\n  ```')
    })

    test('the caret on the empty line a paste ends in stands under the item', () => {
        expect(paste('- a\n  ```\n  |\n  ```', 'x\ny\n').text).toBe('- a\n  ```\n  x\n  y\n  |\n  ```')
    })

    test('dropped text too', () => {
        expect(paste('- a\n  ```\n  |\n  ```', 'a\nb', 'input.drop').text).toBe('- a\n  ```\n  a\n  b|\n  ```')
    })

    test('nothing else is touched', () => {
        for (const [marked, text] of [
            ['```\n|\n```', 'a\nb'],
            ['- a\n  |', 'x\ny'],
            ['- a\n  ```\n  x\n  ```|', '\ny'],
            ['- |```\n  x\n  ```', 'a\nb'],
            ['- a\n  ```\n  |\n  ```', 'one line'],
        ])
            expect(paste(marked!, text!).text).toBe(marked!.replace('|', `${text}|`))
        expect(paste('- a\n  ```\n  |\n  ```', 'a\nb', 'input').text).toBe('- a\n  ```\n  a\nb|\n  ```')
    })
})
