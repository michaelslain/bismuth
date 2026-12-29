// The numbers of a numbered list after every kind of edit, and Tab / Shift+Tab on its items, through
// the extensions and commands the editors mount.
import { describe, expect, test } from 'bun:test'
import { EditorSelection, EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { indentUnit } from '@codemirror/language'
import { deleteCharBackward, deleteLine, history, moveLineDown, moveLineUp, undo } from '@codemirror/commands'
import { continueMarkupOutsideMath, continueOrderedList, enterKeymap, enterLine } from './enterKeymap'
import { canOutdentList, indentLines, indentListItem, outdentLines } from './listIndent'
import { listItems } from './listItems'

/** `|` is the caret; two of them are a selection. */
function edit(marked: string, unit = '    ', tabSize = 4) {
    const at = [...marked.matchAll(/\|/g)].map((m, i) => m.index - i)
    let state = EditorState.create({
        doc: marked.replaceAll('|', ''),
        selection: EditorSelection.range(at[0] ?? 0, at[1] ?? at[0] ?? 0),
        extensions: [
            history(),
            indentUnit.of(unit),
            EditorState.tabSize.of(tabSize),
            markdown({ addKeymap: false, extensions: [{ remove: ['IndentedCode'] }] }),
            enterKeymap,
        ],
    })
    const view = {
        get state() {
            return state
        },
        // deleteLine asks where the caret goes: the same place in the next line does.
        lineWrapping: false,
        moveVertically: (range: unknown) => range,
        dispatch(tr: Transaction | TransactionSpec) {
            state = ('state' in tr ? (tr as Transaction) : state.update(tr as TransactionSpec)).state
        },
    }
    const self = {
        view,
        text: () => state.doc.toString(),
        run(...cmds: ((view: any) => boolean)[]) {
            for (const cmd of cmds) cmd(view)
            return self
        },
        type(text: string) {
            for (const ch of text)
                view.dispatch(state.update(state.replaceSelection(ch), { userEvent: 'input.type' }))
            return self
        },
        put(text: string, userEvent: string) {
            view.dispatch(state.update(state.replaceSelection(text), { userEvent }))
            return self
        },
    }
    return self
}
const enter = (view: any) => continueMarkupOutsideMath(view) || continueOrderedList(view)
const L = (...lines: string[]) => lines.join('\n')

describe('the numbers follow an edit', () => {
    test('deleting an item', () => {
        expect(edit('1. a\n2. b|\n3. c\n4. d').run(deleteLine).text()).toBe('1. a\n2. c\n3. d')
    })
    test('deleting the first item keeps the number the list started with', () => {
        expect(edit('1. a|\n2. b\n3. c').run(deleteLine).text()).toBe('1. b\n2. c')
        expect(edit('5. a|\n6. b\n7. c').run(deleteLine).text()).toBe('5. b\n6. c')
    })
    test('deleting a selection across items', () => {
        expect(edit('1. a\n2. b|b\n3. c\n4. d|d\n5. e').put('', 'delete.selection').text()).toBe('1. a\n2. bd\n3. e')
    })
    test('deleting only the number', () => {
        expect(edit('1. a\n|2. |b\n3. c').put('', 'delete.selection').text()).toBe('1. a\nb\n2. c')
    })
    test('cutting', () => {
        expect(edit('1. a\n|2. b\n3. c\n|4. d').put('', 'delete.cut').text()).toBe('1. a\n2. d')
    })
    test('pasting items in the middle and at the top', () => {
        expect(edit('1. a\n|2. b').put('1. x\n2. y\n', 'input.paste').text()).toBe('1. a\n2. x\n3. y\n4. b')
        expect(edit('|1. a\n2. b').put('7. x\n', 'input.paste').text()).toBe('1. x\n2. a\n3. b')
    })
    test('a list pasted under a blank line keeps its own numbers', () => {
        expect(edit('1. a\n2. b\n\n|').put('1. x\n2. y', 'input.paste').text()).toBe('1. a\n2. b\n\n1. x\n2. y')
    })
    test('moving a line up and down', () => {
        expect(edit('1. a\n2. b|\n3. c').run(moveLineUp).text()).toBe('1. b\n2. a\n3. c')
        expect(edit('1. a|\n2. b\n3. c').run(moveLineDown).text()).toBe('1. b\n2. a\n3. c')
    })
    test('Enter in the middle, also in a list inside a list', () => {
        expect(edit('1. a|\n2. b\n3. c').run(enter).text()).toBe('1. a\n2. \n3. b\n4. c')
        expect(edit('- t\n    1. a|\n    2. b\n- u').run(enter).text()).toBe(
            '- t\n    1. a\n    2. \n    3. b\n- u',
        )
    })
    test('Enter on an item indented a long way', () => {
        expect(edit('            1. a|').run(enter).text()).toBe('            1. a\n            2. ')
    })
    test('a list with blank lines between its items', () => {
        expect(edit('1. a\n\n|2. b\n\n|3. c').put('', 'delete.selection').text()).toBe('1. a\n\n2. c')
    })
    test('an item cut and pasted in a list with blank lines', () => {
        expect(edit('2. b\n\n3. c\n\n|4. d').put('1. a\n\n', 'input.paste').text()).toBe('2. b\n\n3. c\n\n4. a\n\n5. d')
        expect(edit('1. a\n|2. b\n\n|\n3. c').run(moveLineUp).text()).toBe('1. b\n\n2. a\n\n3. c')
    })
    test('an item pasted at the top of a list with blank lines', () => {
        expect(edit('|1. a\n\n2. c').put('2. b\n\n', 'input.paste').text()).toBe('1. b\n\n2. a\n\n3. c')
        expect(edit('|1. a\n2. c').put('1. x\n2. y\n\n', 'input.paste').text()).toBe('1. x\n2. y\n\n1. a\n2. c')
    })
    test('a nested list, and not the list around it', () => {
        expect(edit('1. a\n    1. x|\n    2. y\n2. b').run(deleteLine).text()).toBe('1. a\n    1. y\n2. b')
    })
    test('in a quote', () => {
        expect(edit('> 1. a\n> 2. b|\n> 3. c').run(deleteLine).text()).toBe('> 1. a\n> 2. c')
    })
    test('children stay nested when the number above them grows a digit', () => {
        const doc = L('8. a|', '9. b', '   1. x', '   2. y', '10. c')
        const e = edit(doc).run(enter)
        expect(e.text()).toBe(L('8. a', '9. ', '10. b', '    1. x', '    2. y', '11. c'))
        expect(e.run(undo as any).text()).toBe(doc.replace('|', ''))
        const pasted = edit(L('8. a', '|9. b', '   1. x', '      - deep', '', '   more', '10. c'))
        expect(pasted.put('1. new\n', 'input.paste').text()).toBe(
            L('8. a', '9. new', '10. b', '    1. x', '       - deep', '', '    more', '11. c'),
        )
        expect(edit(L('|9|. b', '   1. x')).type('10').text()).toBe(L('10. b', '    1. x'))
        expect(edit(L('> 8. a|', '> 9. b', '>    - x')).run(enter).text()).toBe(L('> 8. a', '> 9. ', '> 10. b', '>     - x'))
    })
    test('what already reaches the wider number stays where it is', () => {
        const doc = L('8. a|', '9. b', '    1. x', '10. c', 'text')
        expect(edit(doc).run(enter).text()).toBe(L('8. a', '9. ', '10. b', '    1. x', '11. c', 'text'))
        expect(edit(L('98. a|', '99. b', '    1. x', '\t1. y')).run(enter).text()).toBe(
            L('98. a', '99. ', '100. b', '     1. x', '\t 1. y'),
        )
    })
    test('lists inside each other that both grow', () => {
        expect(edit(L('8. a|', '9. b', '   9. x', '      - y')).run(enter).text()).toBe(
            L('8. a', '9. ', '10. b', '    9. x', '       - y'),
        )
    })
    test('an empty item with nothing after its number is an item', () => {
        expect(edit(L('1. a|', '2.', '3. c')).run(deleteLine).text()).toBe(L('1.', '2. c'))
        expect(edit(L('1. a', '2.|', '3. c')).run(deleteLine).text()).toBe(L('1. a', '2. c'))
        expect(edit(L('1. a|', '2.', '3. c')).run(enter).text()).toBe(L('1. a', '2. ', '3.', '4. c'))
        expect(edit(L('1. a', '2.|', '3. c')).run(indentLines).text()).toBe(L('1. a', '    1.', '2. c'))
        expect(edit(L('- [ ] t', '    1. a', '    2.|')).run(enter).text()).toBe(L('- [ ] t', '    1. a', '- [ ] '))
        // For a list the parser does not nest.
        expect(edit(L('1. a', '2.|')).run(continueOrderedList).text()).toBe(L('1. a', ''))
    })
    test('a number with more typed after its dot is text', () => {
        expect(edit(L('1. a', '|', '2. b')).type('3.5 kg').text()).toBe(L('1. a', '3.5 kg', '2. b'))
        expect(edit(L('1. a', '2. b', '|')).type('3. c').text()).toBe(L('1. a', '2. b', '3. c'))
    })
    test('a number typed or pasted as text changes no list below or above it', () => {
        const same = (marked: string, typed: string) =>
            expect(edit(marked).type(typed).text()).toBe(marked.replace('|', typed))
        same('1. a\n\n|\n2. b\n3. c', '3.5 km')
        same('Text\n\n|\n4. b\n5. c', '24.12.2026')
        same('Text\n\n|\n\n4. b\n5. c', '24.12.2026')
        same('> |\n> 4. b\n> 5. c', '24.12.2026')
        same('5. a\n6. b\n\n|\n7. c\n8. d', '7.30 am')
        same('|\n01. a\n02. b', '24.12.2026')
        same('2. b\n   - x\n|\n3.\n\n3. c', '7.30 am')
        expect(edit('2. b\n   - x\n|\n3.\n\n3. c').type('7').run(deleteCharBackward).text()).toBe('2. b\n   - x\n\n3.\n\n3. c')
        expect(edit('1. a\n\n|\n2. b\n3. c').type('3.').run(deleteCharBackward, deleteCharBackward).text()).toBe(
            '1. a\n\n\n2. b\n3. c',
        )
        expect(edit('1. a\n2. b|\n3. c').put(' It opened in\n1999.\nThen more.', 'input.paste').text()).toBe(
            '1. a\n2. b It opened in\n1999.\nThen more.\n3. c',
        )
        expect(edit('1. a\n|').put('Sum:\n42.\n\nend', 'input.paste').text()).toBe('1. a\nSum:\n42.\n\nend')
        expect(edit('1. a\n2. in\n1999.\n3. c|\n4. d').run(deleteLine).text()).toBe('1. a\n2. in\n1999.\n3. d')
    })
    test('two sentence ends that count on from each other are text', () => {
        const years = 'The years were\n1998.\n1999.'
        expect(edit('1. a\n|').put(years, 'input.paste').text()).toBe('1. a\n' + years)
        expect(edit('1. a|').put(' and then\n41.\n42.\nwas it', 'input.paste').text()).toBe('1. a and then\n41.\n42.\nwas it')
        expect(edit('1. a|\n2. b\nwere\n1998.\n1999.').run(deleteLine).text()).toBe('1. b\nwere\n1998.\n1999.')
        expect(edit('1. a\n2. b|\nwere\n1998.\n1999.').run(indentLines).text()).toBe('1. a\n    1. b\nwere\n1998.\n1999.')
        expect(edit('1. a\n|\n2. b').put('see page\n2.\nok', 'input.paste').text()).toBe('1. a\nsee page\n2.\nok\n2. b')
        expect(edit('Chapter\n\n2.\n|\n1. milk\n2. eggs').type('3.5 km').text()).toBe('Chapter\n\n2.\n3.5 km\n1. milk\n2. eggs')
        expect(edit('1. a\n   more|\n2.\n3. c').run(deleteLine).text()).toBe('1. a\n2.\n3. c')
    })
    test('Enter after a sentence that ends in a number keeps the number', () => {
        expect(edit('I was born in\n1999.|').run(enterLine).text()).toBe('I was born in\n1999.\n')
        expect(edit('1. a|\n1999.').run(continueOrderedList).text()).toBe('1. a\n2. \n1999.')
        for (const [text, below] of [
            ['I was born in\n1999. ', ''],
            ['in\n1998. \n1999. ', ''],
            ['> in\n> 1999. ', '> '],
            ['1. a\nborn in\n1999.', ''],
            ['1. a\n   born in\n   1999. ', '   '],
            ['1. born in\n   1999. ', '   '],
            ['1999.', ''],
        ])
            expect(edit(text + '|').run(enterLine).text()).toBe(`${text}\n${below}`)
        expect(edit('in\n1999. |\nThen more').run(enterLine).text()).toBe('in\n1999. \n\nThen more')
    })
    test('Enter on an empty item still ends the list', () => {
        for (const [text, left] of [
            ['1. a\n2. ', '1. a\n'],
            ['3. a\n7. b\n12. ', '3. a\n7. b\n'],
            ['1. a\n   more\n2. ', '1. a\n   more\n'],
            ['in\n3. a\n4. ', 'in\n3. a\n'],
            ['text\n1. ', 'text\n'],
            ['text\n\n5. ', 'text\n\n'],
            ['# H\n5. ', '# H\n'],
            ['- [ ] t\n    1. ', '- [ ] t\n'],
        ])
            expect(edit(text + '|').run(enterLine).text()).toBe(left)
        expect(edit('1. a\n2. |').run(indentLines).text()).toBe('1. a\n    1. ')
    })
    test('an empty item stays one when the item it counted on from goes', () => {
        expect(edit('1. a\n2. b|\n3.').run(deleteLine).text()).toBe('1. a\n2.')
        expect(edit('1. a|\n2.\n\n3. c').run(deleteLine).text()).toBe('1.\n\n2. c')
    })
    test('Enter in item 9 keeps what is nested in it nested in the new item 10', () => {
        expect(edit('8. a\n9. b|\n   - x\n10. c').run(enter).text()).toBe('8. a\n9. b\n10. \n    - x\n11. c')
        expect(edit('> 8. a|\n> 9. b\n>\n>    - x\n> 10. c').run(enter).text()).toBe(
            '> 8. a\n> 9. \n> 10. b\n>\n>     - x\n> 11. c',
        )
        expect(edit('9. a|\n   - x\n   > q\n   - y').run(enter).text()).toBe('9. a\n10. \n    - x\n    > q\n    - y')
        expect(edit('8. a|\n9. b\nlazy\n   - x').run(enter).text()).toBe('8. a\n9. \n10. b\nlazy\n    - x')
    })
    test('Enter at the end of item 9 counts on past the text under it', () => {
        expect(edit('8. a\n9. b|\n\n   text\n10. c').run(enter).text()).toBe('8. a\n9. b\n10. \n\n    text\n11. c')
        expect(edit('9. b|\n\n   text\n\n   - more\n10. c\n11. d').run(enter).text()).toBe(
            '9. b\n10. \n\n    text\n\n    - more\n11. c\n12. d',
        )
        expect(edit('> 99. b|\n>\n>     text\n> 100. c').run(enter).text()).toBe('> 99. b\n> 100. \n>\n>      text\n> 101. c')
        expect(edit('8. x\n9. a|\n   ```\n   code\n\n10. b\n11. c').run(enter).text()).toBe(
            '8. x\n9. a\n10. \n    ```\n    code\n\n11. b\n12. c',
        )
        expect(edit('1. x|\n2. a\n   ```\n   code\n\n   more\n   ```\n3. b').run(enter).text()).toBe(
            '1. x\n2. \n3. a\n   ```\n   code\n\n   more\n   ```\n4. b',
        )
        expect(edit('9. a|\n   ```\n   x\n\ntext\n\n10. b\n11. c').run(enter).text()).toEndWith('text\n\n10. b\n11. c')
        expect(edit('1. a|\n   ```\n   x\n\ntext\n2. b').run(enter).text()).toEndWith('text\n2. b')
        expect(edit('1. a|\n   $$\n   x\n   $$\nwhere x is small\n2. b').run(enter).text()).toEndWith('small\n3. b')
        const both = '9. b|\n\n   text\n10. c'
        expect(edit(both).run(enter, undo as any).text()).toBe(both.replace('|', ''))
    })
    test('one undo takes the edit and the numbers back', () => {
        const doc = '1. a\n2. b\n3. c'
        expect(edit('1. a\n2. b|\n3. c').run(deleteLine, undo as any).text()).toBe(doc)
        expect(edit('1. a\n2. b|\n3. c').run(indentLines as any, undo as any).text()).toBe(doc)
    })
})

describe('numbers the person chose', () => {
    test('typing in and around a list numbered by hand leaves it', () => {
        const doc = '3. a\n7. b\n12. c'
        expect(edit('3. a|\n7. b\n12. c').type('xyz').text()).toBe('3. axyz\n7. b\n12. c')
        expect(edit('20. a\n|\ntext\n7. b').type('x').text()).toBe('20. a\nx\ntext\n7. b')
        expect(edit(doc + '\n\n|').type('hello').text()).toBe(doc + '\n\nhello')
    })
    test('typing between a nested item and its list', () => {
        const doc = '1. a\n    1. b\n\n|\n    2. c'
        expect(edit(doc).type('z').text()).toBe(doc.replace('|', 'z'))
    })
    test('Enter leaves the ones that did not count on', () => {
        expect(edit('3. a\n7. b\n12. c|').run(enter).text()).toBe('3. a\n7. b\n12. c\n13. ')
        expect(edit('3. a|\n7. b\n12. c').run(enter).text()).toBe('3. a\n4. \n7. b\n12. c')
    })
    test('a number typed over is kept, and the ones after it count on', () => {
        expect(edit('1. a\n|2|. b\n3. c').type('5').text()).toBe('1. a\n5. b\n6. c')
        expect(edit('|1|. a\n2. b').type('12').text()).toBe('12. a\n13. b')
    })
    test('a number pasted over is kept', () => {
        expect(edit('1. a\n|2|. b\n3. c').put('5', 'input.paste').text()).toBe('1. a\n5. b\n6. c')
    })
    test('a number deleted key by key and typed again', () => {
        const e = edit('1. a\n2|. b\n3. c').run(deleteCharBackward as any)
        expect(e.type('2').text()).toBe('1. a\n2. b\n3. c')
    })
    test('a new list typed by hand starts where it is told', () => {
        expect(edit('1. a\n2. b\n\ntext\n\n|').type('4. x').text()).toBe('1. a\n2. b\n\ntext\n\n4. x')
    })
    test('code, math and properties are not lists', () => {
        for (const [open, close] of [['```', '```'], ['$$', '$$']])
            expect(edit(L(open!, '1. a', '2. b|', '3. c', close!)).run(deleteLine).text()).toBe(
                L(open!, '1. a', '3. c', close!),
            )
    })
    test('code in a quote, a callout or an item is not a list either', () => {
        for (const [doc, want] of [
            ['> ```\n> 1. a\n> 2. b|\n> 7. c\n> ```', '> ```\n> 1. a\n> 7. c\n> ```'],
            ['> $$\n> 1. a\n> 2. b|\n> 7. c\n> $$', '> $$\n> 1. a\n> 7. c\n> $$'],
            ['- ```\n  1. a\n  2. b|\n  7. c\n  ```', '- ```\n  1. a\n  7. c\n  ```'],
            ['$$\n\n> ```\n> 1. a\n> 2. b|\n> 7. c\n> ```', '$$\n\n> ```\n> 1. a\n> 7. c\n> ```'],
            ['$$\n\n```\n$$\n```\n\n```\n1. a\n2. b|\n3. c\n```', '$$\n\n```\n$$\n```\n\n```\n1. a\n3. c\n```'],
            ['```\n> 1. a\n> 2. b|\n> 7. c\n```', '```\n> 1. a\n> 7. c\n```'],
        ])
            expect(edit(doc!).run(deleteLine).text()).toBe(want!)
        expect(edit('> ```\n> x\n\n1. a\n2. b|\n3. c').run(deleteLine).text()).toBe('> ```\n> x\n\n1. a\n2. c')
        expect(edit('1. ```\n   x\n   ```\n2. b|\n3. c').run(deleteLine).text()).toBe('1. ```\n   x\n   ```\n2. c')
    })
    test('another list or a year under a blank line', () => {
        expect(edit('1. a\n2. b|\n\n1984. A good year.').run(deleteLine).text()).toBe('1. a\n\n1984. A good year.')
        expect(edit('1. a|\n\n1984. A good year.').run(deleteLine).text()).toBe('\n1984. A good year.')
        const two = '1. a\n2. b|\n\n1. x\n2. y'
        expect(edit(two).run(deleteLine).text()).toBe('1. a\n\n1. x\n2. y')
        expect(edit(two).run(indentLines).text()).toBe('1. a\n    1. b\n\n1. x\n2. y')
        expect(edit('1. a\n2. b\n\n1. x|\n\n2. y').run(deleteLine).text()).toBe('1. a\n2. b\n\n\n1. y')
        expect(edit('1. a\n2. b\n\n|').put('1984. X', 'input.paste').text()).toBe('1. a\n2. b\n\n1984. X')
    })
    test('the first number of a list numbered by hand, corrected key by key', () => {
        const back = deleteCharBackward as any
        expect(edit('3|. a\n7. b\n12. c').run(back).type('4').text()).toBe('4. a\n7. b\n12. c')
        expect(edit('1984|. a\n1990. b\n1995. c').run(back, back, back, back).type('1986').text()).toBe(
            '1986. a\n1990. b\n1995. c',
        )
        expect(edit('3.| a\n12. c').type('x').text()).toBe('3.x a\n12. c')
        for (const n of ['1', '3', '5', '20'])
            expect(edit('3|. a\n4. b\n5. c').run(back).type(n).text()).toBe(`${n}. a\n${+n + 1}. b\n${+n + 2}. c`)
    })
    test('a whole list that is pasted, or comes back out of code', () => {
        const list = '3. a\n7. b\n12. c'
        expect(edit('|').put(list, 'input.paste').text()).toBe(list)
        expect(edit('```\n|\n' + list).put('```', 'input.paste').text()).toBe('```\n```\n' + list)
        expect(edit('$$\n|\n' + list + '\n\n$$\ny\n$$').put('$$', 'input').text()).toContain(list)
    })
    test('replacing a number changes that one', () => {
        expect(edit('|2019|. a\n2025. b').put('2018', 'input.replace').text()).toBe('2018. a\n2025. b')
    })
    test('zeros in front stay', () => {
        expect(edit('01. a\n02. b|\n03. c\n04. d').run(deleteLine).text()).toBe('01. a\n02. c\n03. d')
        expect(edit('08. a|\n09. b\n10. c').run(deleteLine).text()).toBe('08. b\n09. c')
        expect(edit('01. a\n02. b\n\n1. x\n2. y|\n3. z').run(deleteLine).text()).toBe('01. a\n02. b\n\n1. x\n2. z')
        expect(edit('1. a\n2. b|\n3. c\n004. d').run(deleteLine).text()).toBe('1. a\n2. c\n003. d')
    })
    test('an item put in a list with zeros in front gets them', () => {
        expect(edit('01. a\n|02. b').put('5. x\n', 'input.paste').text()).toBe('01. a\n02. x\n03. b')
        expect(edit('01. a\n|02. b').put('2. x\n', 'input.paste').text()).toBe('01. a\n02. x\n03. b')
        expect(edit('|01. a\n02. b').put('7. x\n', 'input.paste').text()).toBe('01. x\n02. a\n03. b')
        expect(edit('01. a|\n02. b').run(enter).text()).toBe('01. a\n02. \n03. b')
        expect(edit('01. a\n02. b|').run(enter).text()).toBe('01. a\n02. b\n03. ')
        expect(edit('08. a\n09. b|').run(enter).text()).toBe('08. a\n09. b\n10. ')
        expect(edit('1. a|\n2. b').run(enter).text()).toBe('1. a\n2. \n3. b')
    })
    test('an edit the app makes itself changes no number', () => {
        const e = edit('1. a\n2. b\n3. c')
        e.view.dispatch({ changes: { from: 5, to: 10 } })
        expect(e.text()).toBe('1. a\n3. c')
    })
})

describe('Tab and Shift+Tab on list items', () => {
    test('Tab nests an item, which starts a list of its own', () => {
        expect(edit('1. a\n2. b|\n3. c').run(indentLines).text()).toBe('1. a\n    1. b\n2. c')
    })
    test('Shift+Tab moves it back out, and the ones it leaves behind start over', () => {
        expect(edit('1. a\n    1. b|\n2. c').run(outdentLines).text()).toBe('1. a\n2. b\n3. c')
        expect(edit('1. a\n    1. x\n    2. y|\n    3. z\n2. b').run(outdentLines).text()).toBe(
            '1. a\n    1. x\n2. y\n    1. z\n3. b',
        )
    })
    test('several selected items move together and back', () => {
        const e = edit('1. a\n2. |b\n3. c|\n4. d').run(indentLines)
        expect(e.text()).toBe('1. a\n    1. b\n    2. c\n2. d')
        expect(e.run(outdentLines).text()).toBe('1. a\n2. b\n3. c\n4. d')
    })
    test('one level out, whatever the list was indented with', () => {
        expect(edit('1. a\n   1. b\n      1. c|').run(outdentLines).text()).toBe('1. a\n   1. b\n   2. c')
        expect(edit('1. a\n\t1. b|').run(outdentLines).text()).toBe('1. a\n2. b')
        expect(edit('- a\n  - b\n    - c|').run(outdentLines).text()).toBe('- a\n  - b\n  - c')
    })
    test('with tabs drawn two columns wide', () => {
        const e = edit('- a\n\t- b\n\t\t- c|', '\t', 2).run(outdentLines)
        expect(e.text()).toBe('- a\n\t- b\n\t- c')
        expect(e.run(indentLines).text()).toBe('- a\n\t- b\n\t\t- c')
    })
    test('text selected with an item that cannot move out', () => {
        expect(edit('|- a\n\n    para|').run(outdentLines).text()).toBe('- a\n\npara')
    })
    test('with a 2-space indent a number still goes in far enough to nest', () => {
        const e = edit('1. a\n2. b|', '  ').run(indentLines)
        expect(e.text()).toBe('1. a\n   1. b')
        expect(e.run(outdentLines).text()).toBe('1. a\n2. b')
    })
    test('bullets and tasks', () => {
        const e = edit('- [ ] a\n- [ ] b|').run(indentLines)
        expect(e.text()).toBe('- [ ] a\n    - [ ] b')
        expect(e.run(outdentLines).text()).toBe('- [ ] a\n- [ ] b')
    })
    test('in a quote the item moves, not the quote', () => {
        const e = edit('> 1. a\n> 2. b|').run(indentLines)
        expect(e.text()).toBe('> 1. a\n>     1. b')
        expect(e.run(outdentLines).text()).toBe('> 1. a\n> 2. b')
    })
    test('text outside a list moves by one unit, and not in the chat box', () => {
        expect(edit('te|xt').run(indentLines).text()).toBe('    text')
        expect(edit('    te|xt').run(outdentLines).text()).toBe('text')
        const e = edit('te|xt')
        expect(indentListItem(e.view as any)).toBe(false)
        expect(e.text()).toBe('text')
    })
    test('canOutdentList is true only on a nested item', () => {
        expect(canOutdentList(edit('1. a\n    1. b|').view.state)).toBe(true)
        expect(canOutdentList(edit('1. a|\n    1. b').view.state)).toBe(false)
        expect(canOutdentList(edit('    te|xt').view.state)).toBe(false)
    })
})

test('any run of deletes, moves, indents and outdents leaves every list counting', () => {
    let seed = 7
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 400; round++) {
        const e = edit(L('1. a', '2. b', '    1. c', '    2. d', '        1. e', '3. f', '4. g', '    - h', '5. i'))
        for (let step = 0; step < 12 && e.text(); step++) {
            const { doc } = e.view.state
            const pick = () => doc.line(1 + next(doc.lines)).to
            const [a, b] = [pick(), next(3) ? undefined : pick()]
            e.view.dispatch({ selection: { anchor: a, head: b ?? a } })
            const before = e.text()
            const ops = [deleteLine, moveLineUp, moveLineDown, indentLines, outdentLines, enter]
            const op = next(ops.length)
            e.run(ops[op] as any)
            for (const list of new Set(listItems(e.view.state.doc).map(it => it.list))) {
                if (list.items[0]!.number === null) continue
                const numbers = list.items.map(it => it.number!)
                // Under a blank line a list may start over.
                const right: number[] = []
                for (const [i, it] of list.items.entries())
                    right.push(i === 0 || (it.afterBlank && it.number === 1) ? it.number! : right[i - 1]! + 1)
                if (String(numbers) !== String(right)) throw new Error(`op ${op}\n${before}\n--- gives\n${e.text()}`)
            }
        }
    }
})

describe('a quote inside an item', () => {
    test('the list goes on after it', () => {
        expect(edit('1. a\n2. b|\n   > q\n3. c').run(enter).text()).toBe('1. a\n2. b\n3. \n   > q\n4. c')
        expect(edit('1. a|\n\n   > q\n   >\n   > r\n\n2. c').run(enter).text()).toBe('1. a\n2. \n\n   > q\n   >\n   > r\n\n3. c')
        expect(edit('> 1. a|\n>    > q\n> 2. c').run(enter).text()).toBe('> 1. a\n> 2. \n>    > q\n> 3. c')
        expect(edit('1. a|\n   > > q\n   > r\nlazy\n2. c').run(enter).text()).toBe('1. a\n2. \n   > > q\n   > r\nlazy\n3. c')
    })

    test('a list in the quote counts by itself', () => {
        const its = (text: string) => listItems(EditorState.create({ doc: text }).doc).map(i => [i.line, i.number, i.index])
        expect(its('1. a\n   > 1. x\n   > 2. y\n2. b\n   > 1. z')).toEqual([[1, 1, 0], [2, 1, 0], [3, 2, 1], [4, 2, 1], [5, 1, 0]])
        expect(edit('1. a\n   > 1. x|\n   > 2. y\n2. b').run(enter).text()).toBe('1. a\n   > 1. x\n   > 2. \n   > 3. y\n2. b')
    })

    test('a quote left of the item ends the list, one in the outer item the inner list', () => {
        for (const text of ['1. a|\n> q\n2. c', '1. a|\n  > q\n2. c', '1. a|\n   > q\n> r\n2. c'])
            expect(edit(text).run(enter).text()).toEndWith('\n2. c')
        const items = listItems(EditorState.create({ doc: '1. a\n   1. x\n   > q\n   2. y\n2. b' }).doc)
        expect(items.map(i => [i.index, i.parent?.line ?? 0])).toEqual([[0, 0], [0, 1], [0, 1], [1, 0]])
    })
    test('code in the quote, and code that ends the list', () => {
        const F = '```'
        expect(edit(`1. a\n2. b|\n   > ${F}\n   > x\n   > > y\n   > ${F}\n3. c`).run(enter).text()).toBe(
            `1. a\n2. b\n3. \n   > ${F}\n   > x\n   > > y\n   > ${F}\n4. c`,
        )
        for (const block of [`${F}\ncode\n${F}`, '$$\nx\n$$'])
            expect(edit(`1. a|\n   > q\n${block}\n2. c`).run(enter).text()).toBe(`1. a\n2. \n   > q\n${block}\n2. c`)
    })
})
