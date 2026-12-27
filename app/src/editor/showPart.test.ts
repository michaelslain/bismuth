// app/src/editor/showPart.test.ts
//
// One part of a note in an editor that holds all of it: what shows, what takes edits, and how the
// range follows the text.
import { GlobalWindow } from 'happy-dom'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Annotation, EditorState, Text, Transaction, type ChangeSpec, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
    cursorDocEnd,
    deleteCharBackward,
    deleteCharForward,
    history,
    moveLineDown,
    moveLineUp,
    selectAll,
    undo,
} from '@codemirror/commands'
import { writeColumns } from '../../../core/src/noteColumns'
import { columnHostFacet, columnPlace, setColumnPlace } from './columnHost'
import { columnEdit, columnsIn, textChange } from './columnsDoc'
import { externalReconcileSpec } from './reconcileDispatch'
import { tableSelectionGuard } from './tableWidget'
import { reorderAroundLine } from './taskFold'
import { isShown, partGone, sameShown, sectionAt, showPart, showPartInColumn, shownPart } from './showPart'

const DOM_GLOBALS = [
    'document', 'window', 'navigator', 'Node', 'Element', 'HTMLElement', 'Text', 'DocumentFragment',
    'Event', 'CustomEvent', 'InputEvent', 'KeyboardEvent', 'MouseEvent', 'DOMParser', 'XMLSerializer',
    'getComputedStyle', 'MutationObserver', 'Range', 'NodeFilter',
]
const installed: string[] = []
// `Text` is both a DOM global and CodeMirror's document class, imported above.
const textOf = (s: string) => Text.of(s.split('\n'))

beforeAll(() => {
    const win = new GlobalWindow()
    for (const key of DOM_GLOBALS) {
        if (!(key in globalThis) && key in win) {
            ;(globalThis as Record<string, unknown>)[key] = (win as unknown as Record<string, unknown>)[key]
            installed.push(key)
        }
    }
})

afterAll(() => {
    for (const key of installed) delete (globalThis as Record<string, unknown>)[key]
    installed.length = 0
})

const NOTE = ['# One', 'first', '', '## Two', 'second', 'more', '', '# Three', 'third'].join('\n')
const PART = '## Two\nsecond\nmore'

function mount(doc: string, anchor: string, start?: { from: number; to: number }, more: Extension[] = []) {
    const parent = document.createElement('div')
    document.body.append(parent)
    return new EditorView({
        parent,
        state: EditorState.create({ doc, extensions: [history(), showPart(anchor, start), ...more] }),
    })
}

const partText = (view: EditorView) => {
    const part = shownPart(view.state)
    return part && view.state.sliceDoc(part.from, part.to)
}
const partOf = (state: EditorState) => state.sliceDoc(shownPart(state)!.from, shownPart(state)!.to)
/** The lines the editor draws. */
const drawn = (view: EditorView) =>
    [...view.contentDOM.querySelectorAll(':scope > .cm-line')].map(l => l.textContent)

const type = (view: EditorView, changes: ChangeSpec, userEvent = 'input.type') =>
    view.dispatch({ changes, userEvent })
const at = (view: EditorView, s: string) => view.state.doc.toString().indexOf(s)
const caret = (view: EditorView, pos: number) => view.dispatch({ selection: { anchor: pos } })
const reload = (view: EditorView, next: string) =>
    view.dispatch(externalReconcileSpec(view.state.doc.toString(), next, view.state.selection))

describe('sectionAt', () => {
    const doc = textOf(NOTE)
    const slice = (d: Text, anchor: string) => {
        const r = sectionAt(d, anchor)
        return r && d.sliceString(r.from, r.to)
    }

    test('a heading, a heading path, a block id', () => {
        expect(slice(doc, 'Two')).toBe(PART)
        expect(slice(doc, 'One#Two')).toBe(PART)
        expect(slice(textOf('a\n\nsome words ^w\n\nb'), '^w')).toBe('some words ^w')
    })
    test('a `# x` comment in the frontmatter is not the heading', () => {
        const fm = textOf('---\n# Plan\na: 1\n---\n\n# Plan\nbody')
        expect(slice(fm, 'Plan')).toBe('# Plan\nbody')
        expect(sectionAt(fm, 'Plan')!.from).toBe(fm.line(6).from)
    })
    test('a missing anchor is null', () => {
        expect(sectionAt(doc, 'Nope')).toBeNull()
        expect(sectionAt(doc, '^nope')).toBeNull()
    })
})

describe('showPart', () => {
    test('draws the part and nothing else', () => {
        const view = mount(NOTE, 'Two')
        expect(partText(view)).toBe(PART)
        expect(drawn(view)).toEqual(['## Two', 'second', 'more'])
        expect(view.state.doc.toString()).toBe(NOTE)
    })

    test('hides a single empty line before the part, and an empty one at the end of the note', () => {
        expect(drawn(mount('\n# A\nx\n', 'A'))).toEqual(['# A', 'x'])
    })

    test('a missing anchor shows nothing and takes nothing, until the note holds it', () => {
        const view = mount(NOTE, 'Nope')
        expect(drawn(view)).toEqual([])
        expect(isShown(view.state, 0)).toBe(false)
        type(view, { from: 0, insert: 'x' })
        expect(view.state.doc.toString()).toBe(NOTE)
        reload(view, `${NOTE}\n\n# Nope\nhere`)
        expect(partText(view)).toBe('# Nope\nhere')
    })

    test('a block id shows its block', () => {
        const view = mount('intro\n\n- a ^mine\n    - b\n- c', '^mine')
        expect(partText(view)).toBe('- a ^mine\n    - b')
        expect(drawn(view)).toHaveLength(2)
    })

    test('typing at both edges and in the middle stays inside', () => {
        const view = mount(NOTE, 'Two')
        type(view, { from: at(view, '## Two'), insert: 'start ' })
        type(view, { from: at(view, 'more') + 4, insert: ' end' })
        type(view, { from: at(view, 'second'), insert: 'mid ' })
        expect(partText(view)).toBe('start ## Two\nmid second\nmore end')
    })

    test('a new line at either edge stays inside', () => {
        const view = mount(NOTE, 'Two')
        type(view, { from: shownPart(view.state)!.from, insert: '\n' })
        type(view, { from: shownPart(view.state)!.to, insert: '\nlast' })
        expect(partText(view)).toBe(`\n${PART}\nlast`)
    })

    test('a second heading typed in the part hides nothing, and a renamed one keeps the part', () => {
        const view = mount(NOTE, 'Two')
        type(view, { from: shownPart(view.state)!.to, insert: '\n\n## Other\nx' })
        expect(partText(view)).toBe(`${PART}\n\n## Other\nx`)
        type(view, { from: at(view, 'Two'), to: at(view, 'Two') + 3, insert: 'Zed' })
        expect(partText(view)).toStartWith('## Zed\n')
    })

    test('an edit that reaches outside is rejected whole', () => {
        const view = mount(NOTE, 'Two')
        const { from, to } = shownPart(view.state)!
        caret(view, from)
        deleteCharBackward(view)
        caret(view, to)
        deleteCharForward(view)
        type(view, { from: from - 3, to: from + 3, insert: 'x' })
        type(view, { from: to - 2, to: to + 2, insert: 'x' })
        type(view, { from: 0, insert: 'x' })
        type(view, [{ from: from + 1, insert: 'x' }, { from: 0, insert: 'x' }])
        expect(view.state.doc.toString()).toBe(NOTE)
    })

    test('deleting the last line and replacing every match keep to the part', () => {
        const view = mount(NOTE, 'Two')
        // what "delete line" sends: the line with the break after it
        type(view, { from: at(view, 'more'), to: at(view, 'more') + 5 }, 'delete.line')
        expect(view.state.doc.toString()).toBe(NOTE.replace('more', ''))
        const all = [...view.state.doc.toString().matchAll(/ir|co/g)].map(m => ({ from: m.index, to: m.index + 2, insert: 'X' }))
        type(view, all, 'input.replace.all')
        expect(view.state.doc.toString()).toBe(NOTE.replace('more', '').replace('second', 'seXnd'))
    })
    test('a line does not move past the end of the part', () => {
        const view = mount(NOTE, 'Two')
        caret(view, at(view, 'more'))
        moveLineDown(view)
        caret(view, at(view, '## Two'))
        moveLineUp(view)
        expect(view.state.doc.toString()).toBe(NOTE)
    })
    test('deleting inside works', () => {
        const view = mount(NOTE, 'Two')
        caret(view, shownPart(view.state)!.to)
        deleteCharBackward(view)
        expect(partText(view)).toBe('## Two\nsecond\nmor')
    })

    test('the whole part can be emptied and typed again', () => {
        const view = mount(NOTE, 'Two')
        selectAll(view)
        type(view, { from: view.state.selection.main.from, to: view.state.selection.main.to }, 'delete.selection')
        expect(partText(view)).toBe('')
        type(view, { from: shownPart(view.state)!.from, insert: 'again' })
        expect(partText(view)).toBe('again')
        expect(view.state.doc.toString()).toBe(NOTE.replace(PART, 'again'))
    })

    test('the app\'s own rewrite, with no user event, passes', () => {
        const view = mount(NOTE, 'Two')
        view.dispatch({ changes: { from: 0, insert: 'x' } })
        expect(view.state.doc.toString()).toBe(`x${NOTE}`)
        expect(partText(view)).toBe(PART)
    })

    test('select all selects the part and the end of the document is its end', () => {
        const view = mount(NOTE, 'Two')
        const part = shownPart(view.state)!
        selectAll(view)
        expect({ from: view.state.selection.main.from, to: view.state.selection.main.to }).toEqual(part)
        caret(view, part.from)
        cursorDocEnd(view)
        expect(view.state.selection.main.head).toBe(part.to)
        caret(view, 0)
        expect(view.state.selection.main.head).toBe(part.from)
    })

    test('undo takes back an edit of the part', () => {
        const view = mount(NOTE, 'Two')
        type(view, { from: shownPart(view.state)!.to, insert: ' typed' })
        undo(view)
        expect(view.state.doc.toString()).toBe(NOTE)
        expect(partText(view)).toBe(PART)
    })

    test('a change on disk before, inside and after the part', () => {
        const view = mount(NOTE, 'Two')
        reload(view, NOTE.replace('first', 'first\nadded'))
        expect(partText(view)).toBe(PART)
        reload(view, view.state.doc.toString().replace('second', 'second, changed'))
        expect(partText(view)).toBe('## Two\nsecond, changed\nmore')
        reload(view, view.state.doc.toString().replace('third', 'third\nfourth'))
        expect(partText(view)).toBe('## Two\nsecond, changed\nmore')
        expect(drawn(view)).toEqual(['## Two', 'second, changed', 'more'])
    })

    test('lines written on disk under the part join it, a section written above it does not', () => {
        const view = mount(NOTE, 'Two')
        reload(view, NOTE.replace('more\n', 'more\nand more\n'))
        expect(partText(view)).toBe(`${PART}\nand more`)
        reload(view, view.state.doc.toString().replace('## Two', '## New\nn\n\n## Two'))
        expect(partText(view)).toBe(`${PART}\nand more`)
    })

    test('a change on disk that takes the name away keeps the range', () => {
        const view = mount(NOTE, 'Two')
        reload(view, NOTE.replace('## Two', '## Renamed'))
        expect(partText(view)).toBe('## Renamed\nsecond\nmore')
    })

    test('a change on disk far from it keeps what was typed in view, and a renamed heading stays its own', () => {
        const view = mount(NOTE, 'Two')
        type(view, { from: shownPart(view.state)!.to, insert: '\n\n## New\ntyping' })
        reload(view, view.state.doc.toString().replace('third', 'fourth'))
        expect(partText(view)).toBe(`${PART}\n\n## New\ntyping`)

        const twins = mount('## Notes\nmonday\n\n## Notes\ntuesday\n\n## End\nz', 'Notes')
        type(twins, { from: 3, to: 8, insert: 'Old' })
        reload(twins, twins.state.doc.toString().replace('z', 'y'))
        expect(partText(twins)).toBe('## Old\nmonday')
    })

    test('changes on disk on both sides of a renamed part leave it closed', () => {
        const view = mount(`---\ntags: x\n---\n${NOTE}`, 'Two')
        type(view, { from: at(view, '## Two') + 3, to: at(view, '## Two') + 6, insert: 'Zed' })
        reload(view, view.state.doc.toString().replace('tags: x', 'tags: y').replace('third', 'away'))
        expect(partText(view)).toBe('## Zed\nsecond\nmore')
        reload(view, view.state.doc.toString().replace('first', '1').replace('second', '2').replace('away', '3'))
        expect(partText(view)).toBe('## Zed\n2\nmore')
    })

    test('a task list put in order around one shown task, and undone', () => {
        const view = mount('- [x] a ^x\n- [ ] b\n- [ ] c', '^x')
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '- [ ] b\n- [ ] c\n- [x] a ^x' } })
        expect(partText(view)).toBe('- [x] a ^x')
        undo(view)
        expect(partText(view)).toBe('- [x] a ^x')
    })

    test('Enter in one shown item of a numbered list adds an item', () => {
        const view = mount('1. one ^x\n2. two\n3. three', '^x')
        view.dispatch({
            changes: [
                { from: 9, insert: '\n2. ' },
                { from: 10, to: 11, insert: '3' },
                { from: 17, to: 18, insert: '4' },
            ],
            selection: { anchor: 13 },
            userEvent: 'input',
        })
        expect(view.state.doc.toString()).toBe('1. one ^x\n2. \n2. two\n3. three')
        expect(partText(view)).toBe('1. one ^x\n2. ')
        expect(view.state.selection.main.head).toBe(13)
    })

    test('a caret sent past a table at the end of the part stays in the part', () => {
        const table = '## Two\n\n| a |\n| - |\n| b |'
        const view = mount(`# One\n\n${table}\n\n# Three\nz`, 'Two', undefined, [tableSelectionGuard])
        view.dispatch({ selection: { anchor: at(view, '| b |') + 2 }, userEvent: 'select' })
        expect(view.state.selection.main.head).toBe(shownPart(view.state)!.to)
        view.dispatch({ changes: { from: shownPart(view.state)!.to, insert: '\nbelow' } })
        expect(partText(view)).toBe(`${table}\nbelow`)
    })

    test('a part taken out on disk shows nothing, and shows again when it is back', () => {
        const view = mount(NOTE, 'Two')
        reload(view, NOTE.replace(`${PART}\n\n`, ''))
        expect(partGone(view.state)).toBe(true)
        expect(drawn(view)).toEqual([])
        reload(view, NOTE)
        expect(partText(view)).toBe(PART)
    })

    test('a second part of the same name is not taken for this one', () => {
        const view = mount('## Notes\nmonday\n\n## Notes\ntuesday', 'Notes')
        reload(view, '## Monday\nmonday\n\n## Notes\ntuesday')
        expect(partText(view)).toBe('## Monday\nmonday')
    })

    test('a second part of the same name written on disk is never taken for this one', () => {
        const after = (doc: string, anchor: string, next: string, edit?: (v: EditorView) => void) => {
            const view = mount(doc, anchor)
            edit?.(view)
            reload(view, next)
            return partGone(view.state) ? null : partText(view)
        }
        const one = 'intro\n\n## Notes\nmonday'
        expect(after(one, 'Notes', 'intro\n\n## Notes\ntoday\n\n## Notes\nmonday')).toBe('## Notes\nmonday')
        expect(after(one, 'Notes', 'intro\n\n## Notes\ntoday\n\n## Notes\nmonday\nmore')).toBe('## Notes\nmonday\nmore')
        expect(after(`# Q\n\n## Notes\nmonday`, 'Q#Notes', '# Q\n\n## Notes\ntoday\n\n## Notes\nmonday')).toBe('## Notes\nmonday')
        // with a line just typed at its end
        const enter = (v: EditorView) => type(v, { from: v.state.doc.length, insert: '\n' })
        expect(after(one, 'Notes', 'intro\n\n## Notes\ntoday\n\n## Notes\nmonday\n', enter)).toBe('## Notes\nmonday\n')
        // it was the one taken out
        expect(after('## Notes\nmonday\n\n## Notes\ntuesday', 'Notes', '## Notes\ntuesday')).toBeNull()
        expect(after('## Notes\nmonday\n\n## A\nb\n\n## Notes\ntuesday', 'Notes', '## A\nb\n\n## Notes\ntuesday')).toBeNull()
        // both rewritten: nothing tells which
        expect(after(one, 'Notes', 'intro\n\n## Notes\nx\n\n## Notes\ny')).toBeNull()
        expect(after(one, 'Notes', 'intro\n\n## Notes\nrewritten')).toBe('## Notes\nrewritten')
    })

    test('text written on disk beside a part that changed too stays out of it', () => {
        const view = mount('# A\nx\n\n## Two\nsecond', 'Two')
        reload(view, '# A\nx\n\n## Inserted\nfoo\n\n## Renamed\nsecond')
        expect(partText(view)).toBe('## Renamed\nsecond')
        const under = mount('## Two\nsecond\nmore\n\n## Three\nt', 'Two')
        reload(under, '## Renamed\nsecond\nmore\n\n## New\nn\n\n## Three\nt')
        expect(partText(under)).toBe('## Renamed\nsecond\nmore')
        const block = mount('a\n\nwords ^w\n\nz', '^w')
        reload(block, 'a\n\nnew para\n\nwords changed\n\nz')
        expect(partGone(block.state)).toBe(true)
        const typed = mount('# A\nx\n\n## Two\nsecond\nmore\n\n## Three\nt', 'Two')
        type(typed, { from: at(typed, 'Two'), to: at(typed, 'Two') + 3, insert: 'Zed' })
        reload(typed, '# A\nx\n\n## Inserted\nfoo\n\n## Zod\nsecond\nmore\n\n## Three\nt')
        expect(partText(typed)).not.toContain('Inserted')
        expect(partText(typed)).toContain('second\nmore')
    })

    test('a part is told from its likes by more than its text', () => {
        const after = (doc: string, anchor: string, ...next: string[]) => {
            const view = mount(doc, anchor)
            for (const text of next) reload(view, text)
            return partGone(view.state) ? null : [shownPart(view.state)!.from, partText(view)]
        }
        // twins that read alike, mine written in
        expect(after('# Mon\n\n## Notes\n\n# Tue\n\n## Notes\n', 'Notes', '# Mon\n\n## Notes\nstandup\n\n# Tue\n\n## Notes\n')).toEqual([7, '## Notes\nstandup'])
        // mine filled in and a fresh copy put under it
        expect(after('# Log\n\n## Today\n- agenda', 'Today', '# Log\n\n## Today\n- agenda\n- done\n\n## Today\n- agenda')).toBeNull()
        // mine taken out, its twin left
        expect(after('## Notes\n- [ ] \n\n## A\nx\n\n## Notes\n- [ ] \n', 'Notes', '## A\nx\n\n## Notes\n- [ ] \n')).toBeNull()
        expect(after('## Notes\nmonday\n\n## Notes\ntuesday', 'Notes', '## Notes\ntuesday\nmore')).toBeNull()
        expect(after('# Mon\n## Notes\nm\n\n# Tue\n## Notes\nt', 'Mon#Notes', '# Mon\n\n# Tue\n## Notes\nt\nu')).toBeNull()
        // the second of its name by now, and changed again
        const top = '## Notes\nmonday\nstandup\n\n'
        expect(after('## Notes\nmonday', 'Notes', `${top}## Notes\nmonday`)).toBeNull()
        expect(after('## Notes\nmonday', 'Notes', '## Notes\ntoday\n\n## Notes\nmonday', '## Notes\ntoday\n\n## Notes\nmonday\nmore')).toEqual([16, '## Notes\nmonday\nmore'])
        expect(after('## Notes\nmonday', 'Notes', '## Notes\ntoday\n\n## Notes\nmonday', '## Notes\ntoday\n\n## Notes\nrewritten')).toBeNull()
        // a new section that shares a line or a fence is not a new name for it
        expect(after('## Monday\n- [ ] gym\n- [ ] mail', 'Monday', '## Tuesday\n- [ ] gym\n- [ ] swim')).toBeNull()
        expect(after('## Run\n```sh\nmake\n```', 'Run', '## Deploy\n```sh\nship\n```')).toBeNull()
    })

    test('a marked block is found by its mark', () => {
        const table = '| a |\n| - |\n| 1 |'
        const view = mount(`${table}\n^t\n\nbetween\n\n${table}`, '^t')
        reload(view, `${table}\n| 2 |\n^t\n\nbetween\n\n${table}`)
        expect(partText(view)).toBe(`${table}\n| 2 |`)
        const item = mount('- item ^i\n- next', '^i')
        reload(item, '- item ^i\n    - child\n- next')
        expect(partText(item)).toBe('- item ^i\n    - child')
    })

    test('a part with a second heading typed in it is not taken for a copy of it', () => {
        const view = mount('## C\none\n\n## Z\nz', 'C')
        type(view, { from: shownPart(view.state)!.to, insert: '\n\n## D\nq' })
        reload(view, '## C\none!\n\n## D\nq\n\n## Z\nz\n\n## Archive\n\n## C\none\n\n## D\nq')
        expect([0, null]).toContain(partGone(view.state) ? null : shownPart(view.state)!.from)
        const above = mount('## Notes\nmonday', 'Notes')
        type(above, { from: above.state.doc.length, insert: '\n\n## New\nn' })
        reload(above, '## Notes\ntoday\n\n## Notes\nmonday!\n\n## New\nn')
        expect(partGone(above.state)).toBe(true)
    })

    test('two blocks with one mark, an emptied part and a typed-on twin are given up when in doubt', () => {
        const marks = mount('one ^x\n\nmid\n\ntwo ^x', '^x')
        reload(marks, 'mid\n\ntwo ^x')
        expect(partGone(marks.state)).toBe(true)

        const day = '# Day\n\n## Todo\n- [ ] gym\n\n## Log\nran'
        const emptied = (next: string) => {
            const view = mount(day, 'Todo')
            const { from, to } = shownPart(view.state)!
            type(view, { from, to }, 'delete')
            reload(view, next)
            return partGone(view.state) ? null : shownPart(view.state)!.from
        }
        expect(emptied('# Day\n\n## Plan\n\nswim\n\n\n\n## Log\nran 5k')).toBeNull()
        expect(emptied('# Day\n\n## Plan\nswim\n\n\n\n## Log\nran')).toBe('# Day\n\n## Plan\nswim\n\n'.length)

        const twin = mount('# Mon\n## Notes\na\n\n## Todo\n- [ ] \n\n# Tue\n## Notes\nb', 'Tue#Notes')
        type(twin, { from: twin.state.doc.length, insert: '\n\n## Todo\n- [ ] ' })
        reload(twin, '# Thu\n## Notes\nc\n\n## Todo\n- [ ] ')
        expect(partGone(twin.state)).toBe(true)
    })

    test('a long note is searched in time to type', () => {
        const doc = `${writeColumns(['left', '## In a column\nright'], [1, 1])}\n` + Array.from({ length: 500 }, (_, i) => `## H${i}\n${'line\n'.repeat(9)}`).join('')
        const view = mount(doc, 'H250')
        const started = performance.now()
        for (let i = 0; i < 5; i++) reload(view, view.state.doc.toString().replace('## H251', `more ${i}\n## H251`))
        const each = (performance.now() - started) / 5
        expect(partText(view)).toContain('more 4')
        expect(each).toBeLessThan(100)
    })

    test('a part another took the place of is gone', () => {
        const view = mount('intro\n\n## Two\nt\n\n## Three\nu', 'Two')
        reload(view, 'intro\n\n## Four\nf\n\n## Three\nu')
        expect(partGone(view.state)).toBe(true)
    })

    test('changes on disk at random never show text that stood beside the part', () => {
        let seed = 7
        const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
        let kept = 0
        const blocks = ['## Notes\nmonday', '## Notes\ntuesday', '## Notes\nmine 1', '## A\none\ntwo', '## B\n\nthree', 'loose text']
        for (let i = 0; i < 3000; i++) {
            const mine = '## Notes\nmine 1\nmine 2'
            const around = () => Array.from({ length: rnd(4) }, () => blocks[rnd(blocks.length)]!)
            const above = around().filter(b => !b.startsWith('## Notes'))
            const view = EditorState.create({ doc: [...above, mine, ...around()].join('\n\n'), extensions: showPart('Notes') })
            // loose text under it is part of it
            const own = view.sliceDoc(shownPart(view)!.from, shownPart(view)!.to)
            const now = rnd(3) ? own : own.replace('mine 1', 'mine, changed')
            const doc = [...around(), now, '## End\nz'].join('\n\n')
            const next = view.update(externalReconcileSpec(view.doc.toString(), doc, view.selection)).state
            if (partGone(next)) continue
            kept++
            expect(next.sliceDoc(shownPart(next)!.from, shownPart(next)!.to)).toBe(now)
        }
        expect(kept).toBeGreaterThan(1500)
    })

    test('sections written, changed and taken out at random are never taken for the part', () => {
        let seed = 11
        const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
        type Block = { head: string; body: string[]; mine?: boolean }
        const heads = ['## Notes', '## Notes', '## A', '### Notes', '# Top']
        const lines = ['- [ ] ', 'x', 'y', 'z']
        const make = (): Block => ({ head: heads[rnd(heads.length)]!, body: Array.from({ length: rnd(3) }, () => lines[rnd(4)]!) })
        const write = (all: Block[]) => all.map(b => [b.head, ...b.body].join('\n')).join('\n\n')
        const start = (all: Block[]) => {
            const at = all.findIndex(b => b.mine)
            return at < 0 ? -1 : at === 0 ? 0 : write(all.slice(0, at)).length + 2
        }
        let shown = 0
        const wrong: string[] = []
        for (let i = 0; i < 6000; i++) {
            const all: Block[] = Array.from({ length: 1 + rnd(4) }, make)
            const first = all.findIndex(b => b.head.endsWith('Notes'))
            if (first < 0) continue
            all[first]!.mine = true
            let next = all.map(b => ({ ...b, body: [...b.body] }))
            // one or two things happen to the note between two reads of it
            for (let k = 0; k <= rnd(2); k++) {
                const at = rnd(next.length)
                const what = rnd(4)
                if (what === 0) next.splice(at, 0, make())
                else if (what === 1) next.push(make())
                else if (what === 2 && next.length > 1) next.splice(at, 1)
                else next[at]!.body.splice(rnd(next[at]!.body.length + 1), rnd(2), `new ${k}`)
            }
            const state = EditorState.create({ doc: write(all), extensions: showPart('Notes') })
            const after = state.update(externalReconcileSpec(write(all), write(next), state.selection)).state
            if (write(all) === write(next) || partGone(after)) continue
            shown++
            if (shownPart(after)!.from === start(next)) continue
            // the only one of its name before and after is what the name stands for, whoever wrote it
            const named = (bs: Block[]) => bs.filter(b => b.head.endsWith('Notes')).length
            if (named(all) === 1 && named(next) === 1) continue
            // and a section with every line of the part, or none beside none, cannot be told from it
            const seen = partOf(after).split('\n')
            if (all[first]!.body.every(l => seen.includes(l))) continue
            wrong.push(`${write(all)}\n=>\n${write(next)}\n@${shownPart(after)!.from} not ${start(next)}`)
        }
        expect(wrong.slice(0, 5).join('\n-----\n')).toBe('')
        expect(shown).toBeGreaterThan(2500)
    })

    test('a part named under a heading stays under that heading', () => {
        const after = (doc: string, anchor: string, next: string) => {
            const view = mount(doc, anchor)
            reload(view, next)
            return partGone(view.state) ? null : [shownPart(view.state)!.from, partText(view)]
        }
        const day = (name: string, notes = '') => `## ${name}\n\n### Notes\n${notes}`
        const log = (...days: string[]) => `# Log\n\n${days.join('\n\n')}`
        // the two days trade places in one write, with lines of their own, alike, and with none
        for (const [mon, tue] of [['a', 'b'], ['- [ ] ', '- [ ] '], ['', '']]) {
            const next = log(day('Tue', tue), day('Mon', mon))
            expect(after(log(day('Mon', mon), day('Tue', tue)), 'Mon#Notes', next)).toEqual([
                next.indexOf('### Notes', next.indexOf('## Mon')),
                mon ? `### Notes\n${mon}` : '### Notes',
            ])
        }
        // the day is taken out and another one written
        for (const notes of ['', 'standup'])
            expect(after(log(day('Mon', notes)), 'Mon#Notes', log(day('Wed', notes)))).toBeNull()
        expect(after(log(day('Mon'), day('Tue')), 'Mon#Notes', log(day('Tue'), day('Wed')))).toBeNull()
        // a heading above that the name does not give may change
        expect(after(log(day('Mon', 'a')), 'Mon#Notes', log(day('Mon', 'a')).replace('# Log', '# Diary'))?.[1]).toBe('### Notes\na')
        // typed on, so it is more than the name stands for
        const view = mount(log(day('Mon', 'a'), day('Tue', 'b')), 'Mon#Notes')
        type(view, { from: shownPart(view.state)!.to, insert: '\n\n### More\nc' })
        reload(view, view.state.doc.toString().replace('## Mon', '## Wed'))
        expect(partGone(view.state)).toBe(true)
    })

    test('a task typed under one shown done task keeps the part when the list is put in order', () => {
        const inOrder = (doc: string, typed = '\n- [ ] b') => {
            const view = mount(doc, '^t')
            type(view, { from: shownPart(view.state)!.to, insert: typed })
            const line = view.state.doc.lineAt(shownPart(view.state)!.to).number
            view.dispatch(reorderAroundLine(view.state, line)!)
            return view
        }
        expect(partText(inOrder('- [x] a ^t'))).toBe('- [ ] b\n- [x] a ^t')
        expect(partText(inOrder('- [ ] z\n- [x] a ^t'))).toBe('- [ ] b\n- [x] a ^t')
        expect(partText(inOrder('intro\n\n- [ ] z\n- [x] a ^t\n- [x] y\n\nend'))).toBe('- [ ] b\n- [x] a ^t')
        // a line indented under a task moves with it, also when another task has one that reads the same
        const nested = inOrder('- [x] a ^t\n    - note\n- [ ] z\n    - note')
        expect(nested.state.doc.toString()).toBe('- [ ] b\n- [ ] z\n    - note\n- [x] a ^t\n    - note')
        expect(partText(nested)).toBe('- [ ] b\n- [ ] z\n    - note\n- [x] a ^t\n    - note')
        // a line of the list that now stands between the two shows with them
        const between = inOrder('- [x] y\n- [x] a ^t\n- [ ] c')
        expect(between.state.doc.toString()).toBe('- [ ] b\n- [ ] c\n- [x] y\n- [x] a ^t')
        expect(partText(between)).toBe('- [ ] b\n- [ ] c\n- [x] y\n- [x] a ^t')
        // typing goes on in it
        const { from } = shownPart(between.state)!
        type(between, { from: from + 7, insert: '!' })
        expect(partText(between)).toStartWith('- [ ] b!\n')
    })

    test('a selection outside after a change on disk moves into the part', () => {
        const view = mount(NOTE, 'Two')
        caret(view, shownPart(view.state)!.from)
        reload(view, '# Three\nthird\n\n## Two\nsecond\nmore\n')
        const part = shownPart(view.state)!
        expect(partText(view)).toBe(PART)
        const { head } = view.state.selection.main
        expect(head >= part.from && head <= part.to).toBe(true)
    })

    test('`start` is the range, on whole lines and inside the document', () => {
        const view = mount(NOTE, 'Two', { from: NOTE.indexOf('second') + 2, to: NOTE.indexOf('more') + 1 })
        expect(partText(view)).toBe('second\nmore')
        expect(partText(mount(NOTE, 'Two', { from: NOTE.indexOf('third'), to: 9999 }))).toBe('third')
    })

    test('isShown and sameShown', () => {
        const view = mount(NOTE, 'Two')
        const { from, to } = shownPart(view.state)!
        expect([isShown(view.state, from), isShown(view.state, to), isShown(view.state, 0)]).toEqual([true, true, false])
        const before = view.state
        caret(view, to)
        expect(sameShown(before, view.state)).toBe(true)
        type(view, { from: to, insert: 'x' })
        expect(sameShown(before, view.state)).toBe(false)
        expect(isShown(EditorState.create({ doc: 'a' }), 0)).toBe(true)
    })

    test('a column of a note that shows whole is untouched', () => {
        const root = new EditorView({ state: EditorState.create({ doc: 'a' }) })
        const column = new EditorView({
            state: EditorState.create({
                doc: 'a',
                extensions: [
                    columnHostFacet.of({ root, parent: root, deleteColumn: () => false }),
                    columnPlace,
                    showPartInColumn(),
                ],
            }),
        })
        expect(shownPart(column.state)).toBeNull()
        type(column, { from: 1, insert: 'b' })
        expect(column.state.doc.toString()).toBe('ab')
    })
})

// ── side by side columns ─────────────────────────────────────────────────────────────────────
// columnsBlock.ts needs Solid, so this stands in for what it does between a note and its columns:
// one editor per column, a column's edit sent to the note through `columnEdit`, and the note's
// change brought back with each column's place.

type Column = { view: EditorView; block: number; column: number; parent: EditorView }

/** On a column's transaction: it repeats what the note holds, so it is not sent back. */
const fromNote = Annotation.define<boolean>()

function mountNote(doc: string, anchor: string) {
    const columns: Column[] = []
    const follow = (self: () => EditorView) =>
        EditorView.updateListener.of(u => {
            if (!u.docChanged && !u.transactions.some(tr => tr.effects.some(e => e.is(setColumnPlace)))) return
            for (const c of columns.filter(c => c.parent === self())) {
                const span = columnsIn(u.state.doc)[c.block]!.columns[c.column]!
                const change = textChange(c.view.state.doc.toString(), span.text)
                if (change) c.view.dispatch({ changes: change, annotations: fromNote.of(true) })
                const place = (u.state.field(columnPlace, false) ?? 0) + span.from
                c.view.dispatch({ effects: setColumnPlace.of(place) })
            }
        })
    const root: EditorView = mount(doc, anchor, undefined, [follow(() => root)])
    const column = (parent: EditorView, block: number, index: number): EditorView => {
        const span = columnsIn(parent.state.doc)[block]!.columns[index]!
        const el = document.createElement('div')
        document.body.append(el)
        const view: EditorView = new EditorView({
            parent: el,
            state: EditorState.create({
                doc: span.text,
                extensions: [
                    columnHostFacet.of({ root, parent, deleteColumn: () => false }),
                    columnPlace.init(() => (parent.state.field(columnPlace, false) ?? 0) + span.from),
                    showPartInColumn(),
                    follow(() => view),
                ],
            }),
            dispatchTransactions(trs, own) {
                own.update(trs)
                const tr = trs[trs.length - 1]!
                if (!tr.docChanged || tr.annotation(fromNote)) return
                const now = columnsIn(parent.state.doc)[block]!.columns[index]!
                const { changes } = columnEdit(now, tr.changes, own.state.doc)
                const event = tr.annotation(Transaction.userEvent)
                parent.dispatch({ changes, ...(event ? { userEvent: event } : {}) })
            },
        })
        columns.push({ view, block, column: index, parent })
        return view
    }
    return { root, column }
}

const away = (view: EditorView) => view.dom.hasAttribute('data-part-away')
const BESIDE = `# Top\n\n${writeColumns(['## Plan\nleft', '## Plan\nright'])}\n\nafter`

describe('a part in a side by side column', () => {
    test('the column holds its share, the others are away', () => {
        const { root, column } = mountNote(BESIDE, 'Plan')
        const left = column(root, 0, 0)
        const right = column(root, 0, 1)
        expect(partText(root)).toBe('## Plan\nleft')
        expect(shownPart(left.state)).toBeNull()
        expect(away(left)).toBe(false)
        expect(away(right)).toBe(true)
        expect(shownPart(right.state)).toEqual({ from: 0, to: 0 })
        expect(isShown(right.state, 0)).toBe(false)
        type(right, { from: 0, insert: 'x' })
        expect(right.state.doc.toString()).toBe('## Plan\nright')
        expect(root.state.doc.toString()).toBe(BESIDE)
    })

    test('the note hides what is around the block', () => {
        const { root } = mountNote(BESIDE, 'Plan')
        expect(drawn(root).join('\n')).not.toContain('# Top')
        expect(drawn(root).join('\n')).not.toContain('after')
        expect(drawn(root).join('\n')).toContain('## Plan')
    })

    test('a column that holds more than the part hides the rest of itself', () => {
        const doc = `${writeColumns(['intro\n\n## Plan\nleft\n\n## Next\nn', 'other'])}`
        const { root, column } = mountNote(doc, 'Plan')
        const left = column(root, 0, 0)
        expect(partText(left)).toBe('## Plan\nleft')
        expect(drawn(left)).toEqual(['## Plan', 'left'])
        type(left, { from: 0, insert: 'x' })
        expect(left.state.doc.toString()).toStartWith('intro')
        selectAll(left)
        expect(left.state.sliceDoc(left.state.selection.main.from, left.state.selection.main.to)).toBe('## Plan\nleft')
        type(left, { from: shownPart(left.state)!.to, insert: ' typed' })
        expect(root.state.doc.toString()).toBe(doc.replace('left', 'left typed'))
        expect(partText(left)).toBe('## Plan\nleft typed')
        expect(partText(root)).toBe('## Plan\nleft typed')
    })

    test('the blank lines the note writes around a column\'s text do not reject its edit', () => {
        const doc = '<!-- columns -->\nintro\n\n## Plan\nleft\n<!-- column -->\nother\n<!-- /columns -->'
        const { root, column } = mountNote(doc, 'Plan')
        const left = column(root, 0, 0)
        type(left, { from: shownPart(left.state)!.to, insert: '!' })
        expect(root.state.doc.toString()).toContain('## Plan\nleft!\n\n<!-- column -->')
        // the blank line written under the text falls in the note's range; the column's own does not have it
        expect(partText(root)).toBe('## Plan\nleft!\n')
        expect(partText(left)).toBe('## Plan\nleft!')
    })

    test('emptied, the column still takes the typing', () => {
        const { root, column } = mountNote(BESIDE, 'Plan')
        const left = column(root, 0, 0)
        type(left, { from: 0, to: left.state.doc.length }, 'delete.selection')
        expect(left.state.doc.toString()).toBe('')
        expect(away(left)).toBe(false)
        type(left, { from: 0, insert: 'again' })
        expect(left.state.doc.toString()).toBe('again')
        expect(root.state.doc.toString()).toContain('\n\nagain\n\n<!-- column -->')
        expect(partText(root)).toContain('again')
    })

    test('columns follow a change on disk', () => {
        const { root, column } = mountNote(BESIDE, 'Plan')
        const left = column(root, 0, 0)
        const right = column(root, 0, 1)
        reload(root, BESIDE.replace('# Top', '# Top\n\nmore above').replace('right', 'right, changed'))
        expect(away(left)).toBe(false)
        expect(away(right)).toBe(true)
        expect(partText(root)).toBe('## Plan\nleft')
    })

    test('nested: only the inner column that holds the part shows', () => {
        const inner = writeColumns(['a', '## Plan\nx'])
        const { root, column } = mountNote(writeColumns([inner, 'z']), 'Plan')
        const outer = column(root, 0, 0)
        const other = column(root, 0, 1)
        const a = column(outer, 0, 0)
        const b = column(outer, 0, 1)
        expect([away(outer), away(other), away(a), away(b)]).toEqual([false, true, true, false])
        type(b, { from: b.state.doc.length, insert: 'y' })
        expect(root.state.doc.toString()).toContain('## Plan\nxy')
        expect(outer.state.doc.toString()).toContain('## Plan\nxy')
    })

    test('a part that holds the whole block shows every column whole', () => {
        const { root, column } = mountNote(`${BESIDE.replace('# Top', '# All')}\n\n# Next`, 'All')
        const left = column(root, 0, 0)
        const right = column(root, 0, 1)
        expect([shownPart(left.state), shownPart(right.state), away(left), away(right)]).toEqual([null, null, false, false])
        type(right, { from: right.state.doc.length, insert: '!' })
        expect(root.state.doc.toString()).toContain('right!')
        type(root, { from: root.state.doc.length, insert: 'x' })
        expect(root.state.doc.toString()).not.toEndWith('x')
    })
})
