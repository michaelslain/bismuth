// Whole lines arriving from outside (a voice note's words, a row an agent appended) while the person
// types in the same place: they stay lines of their own, and the caret stays with the typing.
import { describe, expect, test } from 'bun:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { insertedLines } from './insertedLines'
import { externalReconcileSpec } from './reconcileDispatch'
import { baseAfterSave, threeWayMerge } from './saveReconcile'

const E = '![[attachments/voice.wav]]'
const W = 'And so my fellow Americans.'
const merged = (base: string, local: string, disk: string) => threeWayMerge(base, local, disk)
const clean = (text: string) => ({ text, conflict: false })

describe('insertedLines', () => {
    test('finds whole lines at their line start', () => {
        expect(insertedLines(`${E}\nafter`, `${E}\n${W}\nafter`)).toEqual({
            at: E.length + 1,
            text: `${W}\n`,
            side: 'above',
        })
    })
    test('a line below that starts with the same words does not pull them inside it', () => {
        expect(insertedLines(`${E}\nAnd so on\n`, `${E}\n${W}\nAnd so on\n`)).toEqual({
            at: E.length + 1,
            text: `${W}\n`,
            side: 'above',
        })
    })
    test('a line equal to the one below it, and a line at the top', () => {
        expect(insertedLines('a\nb\n', 'a\nb\nb\n')).toEqual({ at: 4, text: 'b\n', side: 'above' })
        expect(insertedLines('b\n', 'a\nb\n')).toEqual({ at: 0, text: 'a\n', side: 'above' })
    })
    test('below a last line that has no newline', () => {
        expect(insertedLines(E, `${E}\n${W}`)).toEqual({ at: E.length, text: `\n${W}`, side: 'below' })
    })
    test('anything else is not whole lines', () => {
        expect(insertedLines('a\nb', 'a\nb')).toBeNull()
        expect(insertedLines('a\nb', 'a\nbc')).toBeNull()
        expect(insertedLines('a\nb', 'a\nxb')).toBeNull()
        expect(insertedLines('a\nb', 'a\nc\nd')).toBeNull()
        expect(insertedLines('a\nb', 'a')).toBeNull()
    })
})

describe('words landing where the person types', () => {
    test('typed on the empty line under the embed, nothing below', () => {
        expect(merged(`${E}\n`, `${E}\ntyped`, `${E}\n${W}\n`)).toEqual(clean(`${E}\n${W}\ntyped`))
    })
    test('typed on the empty line under the embed, text below', () => {
        expect(merged(`${E}\n\nafter\n`, `${E}\ntyped\nafter\n`, `${E}\n${W}\n\nafter\n`)).toEqual(
            clean(`${E}\n${W}\ntyped\nafter\n`),
        )
    })
    test('typed at the start, middle and end of a line that is already there', () => {
        const disk = `${E}\n${W}\nAnd mine\n`
        for (const mine of ['xAnd mine', 'An and mine', 'And my mine', 'And mine too', 'And', ''])
            expect(merged(`${E}\nAnd mine\n`, `${E}\n${mine}\n`, disk)).toEqual(
                clean(`${E}\n${W}\n${mine}\n`),
            )
    })
    test('the embed is the last line, with no newline after it', () => {
        const disk = `${E}\n${W}`
        expect(merged(E, `${E}\ntyped`, disk)).toEqual(clean(`${E}\n${W}\ntyped`))
        expect(merged(E, `${E}\n`, disk)).toEqual(clean(`${E}\n${W}\n`))
        expect(merged(E, `${E} tail`, disk)).toEqual(clean(`${E} tail\n${W}`))
        expect(merged(E, `${E} tail\nmore`, disk)).toEqual(clean(`${E} tail\n${W}\nmore`))
    })
    test('a line typed above the embed, and one joined onto it', () => {
        expect(merged(`top\n${E}\n`, `top\nnew\n${E}\n`, `top\n${E}\n${W}\n`)).toEqual(
            clean(`top\nnew\n${E}\n${W}\n`),
        )
        expect(merged(`${E}\nnext\n`, `${E}next\n`, `${E}\n${W}\nnext\n`)).toEqual(
            clean(`${E}next\n${W}\n`),
        )
    })
    test('edits above and below in one save: the words go under the embed', () => {
        expect(merged(`top\n${E}\nend`, `top x\n${E}\ny end`, `top\n${E}\n${W}\nend`)).toEqual(
            clean(`top x\n${E}\n${W}\ny end`),
        )
        expect(merged(`${E}\nend`, `${E} x\ny end`, `${E}\n${W}\nend`)).toEqual(
            clean(`${E} x\n${W}\ny end`),
        )
    })
    test('the line above was edited away together with both sides: below the edit, not lost', () => {
        expect(merged(`top\n${E}\nend\nlast`, 'all new\nlast', `top\n${E}\n${W}\nend\nlast`)).toEqual(
            clean(`all new\n${W}\nlast`),
        )
    })
    test('text added to the same line from both sides is joined as before', () => {
        expect(merged('a', 'ab', 'ac')).toEqual(clean('abc'))
    })
    test('a replaced word is not brought back by characters added in front of it', () => {
        expect(merged('say foo', 'say bar', 'say xfoo')).toEqual(clean('say xbar'))
    })
})

describe('the merge base after a save', () => {
    const base = `${E}\n`
    const disk = `${E}\n${W}\n`
    test('typing during the write does not delete what the write merged in', () => {
        const saved = `${E}\none`
        const written = merged(base, saved, disk).text
        const buffer = `${E}\none two`
        const next = merged(baseAfterSave(saved, written, buffer), buffer, written)
        expect(next).toEqual(clean(`${E}\n${W}\none two`))
    })
    test('nothing typed during the write: the buffer takes what was written', () => {
        const saved = `${E}\none`
        const written = merged(base, saved, disk).text
        expect(baseAfterSave(saved, written, saved)).toBe(written)
    })
})

describe('the caret when whole lines arrive', () => {
    const caretAfter = (current: string, next: string, head: number) => {
        const state = EditorState.create({ doc: current, selection: EditorSelection.cursor(head) })
        const after = state.update(externalReconcileSpec(current, next, state.selection)).state
        expect(after.doc.toString()).toBe(next)
        const line = after.doc.lineAt(after.selection.main.head)
        return [line.text, after.selection.main.head - line.from] as const
    }
    const P = E.length + 1
    test('start, middle and end of the typed line', () => {
        for (const col of [0, 2, 8])
            expect(caretAfter(`${E}\nAnd mine\n`, `${E}\n${W}\nAnd mine\n`, P + col)).toEqual([
                'And mine',
                col,
            ])
    })
    test('an empty last line, and a caret on the embed line', () => {
        expect(caretAfter(`${E}\n`, `${E}\n${W}\n`, P)).toEqual(['', 0])
        expect(caretAfter(E, `${E}\n${W}`, E.length)).toEqual([E, E.length])
    })
    test('a selection keeps the same text', () => {
        const current = `${E}\nmine\n`
        const state = EditorState.create({ doc: current, selection: EditorSelection.single(P, P + 4) })
        const after = state.update(
            externalReconcileSpec(current, `${E}\n${W}\nmine\n`, state.selection),
        ).state
        const { from, to } = after.selection.main
        expect(after.sliceDoc(from, to)).toBe('mine')
    })
})

// Every split of typing around the moment the words land, saved at every point: nothing is lost.
test('typing key by key across the landing keeps the words and the typed line whole', () => {
    const typed = 'And so I typed this'
    for (const start of [E, `${E}\n`, `${E}\n\nbelow\n`]) {
        const disk0 = start === E ? `${E}\n${W}` : `${E}\n${W}\n${start.slice(P0)}`
        for (let before = 0; before <= typed.length; before++) {
            for (let during = before; during <= typed.length; during++) {
                const buf = (n: number) =>
                    start === E
                        ? n ? `${E}\n${typed.slice(0, n)}` : E
                        : `${E}\n${typed.slice(0, n)}${start.slice(P0)}`
                const saved = buf(before)
                const written = threeWayMerge(start, saved, disk0).text
                const now = buf(during)
                const next = threeWayMerge(baseAfterSave(saved, written, now), now, written)
                const want = during === before ? written : next.text
                expect(want.split('\n').slice(0, 3)).toEqual(
                    during || start !== E ? [E, W, typed.slice(0, during)] : [E, W],
                )
                expect(next.conflict).toBe(false)
            }
        }
    }
})
const P0 = E.length + 1
