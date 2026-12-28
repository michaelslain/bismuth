import { describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { setTaskLineStatus } from '../../../core/src/taskStatus'
import { repeatsAt, setTaskBox, taskBoxAt } from './taskBox'

const make = (lines: string[]) =>
    EditorState.create({
        doc: lines.join('\n'),
        extensions: [history()],
    })
const TODAY = '2026-09-30'
const DONE = `[done ${TODAY}]`
/** The note after line `n` (from 1) has its box put to `char`. */
const put = (lines: string[], n: number, char: string) => {
    const s = make(lines)
    return s.update(setTaskBox(s, s.doc.line(n).from, char, TODAY)!).state.doc.toString().split('\n')
}

const RENT = '- [ ] rent [due 2026-09-30] [every month]'
const NEXT = '- [ ] rent [due 2026-10-30] [every month]'

describe('setTaskBox', () => {
    test('done and cancelled write the next occurrence above, the line the server would write', () => {
        for (const char of ['x', '-']) {
            const [next, resolved] = put([RENT], 1, char)
            expect(next).toBe(NEXT)
            expect(resolved).toBe(RENT.replace('[ ]', `[${char}]`) + (char === 'x' ? ` ${DONE}` : ''))
            expect([next, resolved]).toEqual(setTaskLineStatus(RENT, char, TODAY).split('\n'))
        }
    })

    test('nothing is spawned without a new resolution, a rule or a date', () => {
        expect(put([RENT], 1, '/')).toHaveLength(1)
        expect(put([RENT.replace('[ ]', '[x]')], 1, '-')).toHaveLength(1)
        expect(put([RENT.replace('[ ]', '[-]')], 1, 'x')).toHaveLength(1)
        expect(put([RENT.replace('[ ]', '[x]')], 1, ' ')).toEqual([RENT])
        expect(put(['- [ ] milk'], 1, 'x')).toEqual([`- [x] milk ${DONE}`])
        expect(put(['- [ ] gym [every week]'], 1, 'x')).toHaveLength(1)
    })

    test('the resolved line sinks with its children and the next one keeps the place', () => {
        expect(put(['# home', RENT, '    - [ ] ask Ana', '- [ ] milk', '', 'text'], 2, 'x')).toEqual([
            '# home',
            NEXT,
            '- [ ] milk',
            `${RENT.replace('[ ]', '[x]')} ${DONE}`,
            '    - [ ] ask Ana',
            '',
            'text',
        ])
    })

    test('indent and bullet are the line’s own, and an old done date is not carried over', () => {
        expect(put(['- [ ] a', '    * [ ] gym [every week] [scheduled 2026-09-01] [done 2026-08-25]'], 2, 'x')).toEqual([
            '- [ ] a',
            '    * [ ] gym [every week] [scheduled 2026-09-08]',
            '    * [x] gym [every week] [scheduled 2026-09-01] [done 2026-08-25]',
        ])
    })

    test('one undo takes the whole edit back', () => {
        const lines = [RENT, '- [ ] milk']
        let s = make(lines)
        s = s.update(setTaskBox(s, 0, 'x', TODAY)!).state
        expect(s.doc.lines).toBe(3)
        expect(s.doc.toString()).toContain(DONE)
        undo({ state: s, dispatch: tr => (s = tr.state) })
        expect(s.doc.toString()).toBe(lines.join('\n'))
    })

    test('off a task, or past the end of a note that shrank, there is no edit', () => {
        const s = make(['text', '- bullet'])
        expect(setTaskBox(s, 0, 'x', TODAY)).toBeNull()
        expect(setTaskBox(s, 500, 'x', TODAY)).toBeNull()
        expect(repeatsAt(s, 500)).toBe(false)
        expect(repeatsAt(make([RENT]), 0)).toBe(true)
        expect(repeatsAt(make([RENT.replace('[ ]', '[x]')]), 0)).toBe(false)
        expect(taskBoxAt(make([RENT]), 9)).toEqual({ from: 3, char: ' ' })
    })
})

describe('setTaskBox and the done date', () => {
    test('a tick writes it once, an untick takes it off', () => {
        expect(put(['- [ ] milk'], 1, 'x')).toEqual([`- [x] milk ${DONE}`])
        expect(put([`- [x] milk ${DONE}`], 1, ' ')).toEqual(['- [ ] milk'])
    })

    test('any status that is not done takes it off, wherever it sits', () => {
        for (const char of ['/', ' ', '-']) {
            expect(put([`- [x] milk ${DONE} [high]`], 1, char)).toEqual([`- [${char}] milk [high]`])
        }
        expect(put(['- [ ] milk ✅ 2026-09-01'], 1, '/')).toEqual(['- [/] milk'])
    })

    test('a done date already there is kept, a stale emoji one counts', () => {
        expect(put(['- [/] milk'], 1, 'x')).toEqual([`- [x] milk ${DONE}`])
        expect(put(['- [ ] milk [done 2026-09-01]'], 1, 'x')).toEqual(['- [x] milk [done 2026-09-01]'])
        expect(put(['- [ ] milk ✅ 2026-09-01'], 1, 'x')).toEqual(['- [x] milk ✅ 2026-09-01'])
        // a line already done only changes its box
        expect(put(['- [X] milk  '], 1, 'x')).toEqual(['- [x] milk  '])
    })

    test('a comment at the end of the line is left alone', () => {
        expect(put(['- [ ] milk %%ask Ana%%'], 1, 'x')).toEqual([`- [x] milk %%ask Ana%% ${DONE}`])
        expect(put([`- [x] milk ${DONE} %%not [done 2026-01-01]%%`], 1, ' ')).toEqual([
            '- [ ] milk %%not [done 2026-01-01]%%',
        ])
    })

    test('indent, bullet and trailing spaces', () => {
        expect(put(['- [ ] a', '  * [ ] milk   '], 2, 'x')).toEqual(['- [ ] a', `  * [x] milk ${DONE}`])
        expect(put([`\t+ [x] milk ${DONE}`], 1, ' ')).toEqual(['\t+ [ ] milk'])
    })

    test('a repeating task’s resolved line gets the date and the next one has none', () => {
        const [next, resolved] = put(['* [ ] gym [every week] [due 2026-09-30]'], 1, 'x')
        expect(next).toBe('* [ ] gym [every week] [due 2026-10-07]')
        expect(resolved).toBe(`* [x] gym [every week] [due 2026-09-30] ${DONE}`)
    })

    test('a box core reads no task from only changes its character', () => {
        expect(put(['- [ ]'], 1, 'x')).toEqual(['- [x]'])
        expect(put(['-  [ ] milk'], 1, 'x')).toEqual(['-  [x] milk'])
    })

    test('a caret on the line stays where it was, ticking and unticking', () => {
        let s = make(['- [ ] milk and bread'])
        for (const at of [6, 10, s.doc.length]) {
            let t = s.update({ selection: { anchor: at } }).state
            t = t.update(setTaskBox(t, 0, 'x', TODAY)!).state
            expect(t.doc.toString()).toBe(`- [x] milk and bread ${DONE}`)
            expect(t.selection.main.head).toBe(at)
            t = t.update(setTaskBox(t, 0, ' ', TODAY)!).state
            expect(t.selection.main.head).toBe(at)
        }
    })
})
