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
/** The note after line `n` (from 1) has its box put to `char`. */
const put = (lines: string[], n: number, char: string) => {
    const s = make(lines)
    return s.update(setTaskBox(s, s.doc.line(n).from, char)!).state.doc.toString().split('\n')
}

const RENT = '- [ ] rent [due 2026-09-30] [every month]'
const NEXT = '- [ ] rent [due 2026-10-30] [every month]'

describe('setTaskBox', () => {
    test('done and cancelled write the next occurrence above, the line the server would write', () => {
        for (const char of ['x', '-']) {
            const [next, resolved] = put([RENT], 1, char)
            expect(next).toBe(NEXT)
            expect(resolved).toBe(RENT.replace('[ ]', `[${char}]`))
            expect(next).toBe(setTaskLineStatus(RENT, char, '2026-09-30').split('\n')[0]!)
        }
    })

    test('nothing is spawned without a new resolution, a rule or a date', () => {
        expect(put([RENT], 1, '/')).toHaveLength(1)
        expect(put([RENT.replace('[ ]', '[x]')], 1, '-')).toHaveLength(1)
        expect(put([RENT.replace('[ ]', '[-]')], 1, 'x')).toHaveLength(1)
        expect(put([RENT.replace('[ ]', '[x]')], 1, ' ')).toEqual([RENT])
        expect(put(['- [ ] milk'], 1, 'x')).toEqual(['- [x] milk'])
        expect(put(['- [ ] gym [every week]'], 1, 'x')).toHaveLength(1)
    })

    test('the resolved line sinks with its children and the next one keeps the place', () => {
        expect(put(['# home', RENT, '    - [ ] ask Ana', '- [ ] milk', '', 'text'], 2, 'x')).toEqual([
            '# home',
            NEXT,
            '- [ ] milk',
            RENT.replace('[ ]', '[x]'),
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
        s = s.update(setTaskBox(s, 0, 'x')!).state
        expect(s.doc.lines).toBe(3)
        undo({ state: s, dispatch: tr => (s = tr.state) })
        expect(s.doc.toString()).toBe(lines.join('\n'))
    })

    test('off a task, or past the end of a note that shrank, there is no edit', () => {
        const s = make(['text', '- bullet'])
        expect(setTaskBox(s, 0, 'x')).toBeNull()
        expect(setTaskBox(s, 500, 'x')).toBeNull()
        expect(repeatsAt(s, 500)).toBe(false)
        expect(repeatsAt(make([RENT]), 0)).toBe(true)
        expect(repeatsAt(make([RENT.replace('[ ]', '[x]')]), 0)).toBe(false)
        expect(taskBoxAt(make([RENT]), 9)).toEqual({ from: 3, char: ' ' })
    })
})
