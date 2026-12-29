// The base views' writes and keys over the real components: what a deck over another base's rows may
// write, which deck in a split answers a key, and what stays on screen when a write is refused.
import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

let got: Record<string, any>

beforeAll(async () => {
    const run = Bun.spawn(
        [process.execPath, '--conditions=browser', join(import.meta.dir, '_deckViews.ts')],
        { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])
    const line = stdout.split('\n').find(l => l.startsWith('RESULT '))
    if (!line) throw new Error(stderr)
    got = JSON.parse(line.slice(7))
}, 300_000)

describe('flashcards', () => {
    test('a deck over another base is practice only', () => {
        expect(got.viewDeck).toEqual({ shown: true, edit: false, cards: false, writes: [] })
    })
    test('only the focused deck answers, and none from behind a dialog', () => {
        expect(got.split).toEqual({ behindDialog: [false, false], revealed: [false, true] })
    })
    test('a deck in its own render root answers only keys from its pane', () => {
        expect(got.block).toEqual({ fromOutside: false, fromInside: true })
    })
    test('a refused review is not counted, and both refusals are said', () => {
        expect(got.refused).toEqual({ good: '0', review: true, reset: true })
    })
})

describe('base settings', () => {
    test('reset then save pins no column list', () => {
        expect(got.reset_plain).toEqual([])
    })
    test('reset then save removes order:', () => {
        expect(got.reset_ordered).toEqual([['/delete-property', 'order', null]])
    })
})

describe('edit cards', () => {
    test('a refused reorder puts the list back, so the next write hits its own row', () => {
        expect(got.cards).toEqual({ row0: 'one', said: true })
    })
    test('a card changed elsewhere is shown as the file has it, so a retry is not refused again', () => {
        expect(got.changedElsewhere).toEqual(['theirs', 'two'])
    })
})

describe('heatmap', () => {
    test('clearing a day that writes nothing shows the stored value', () => {
        expect(got.cleared).toEqual({ value: '4', writes: 0 })
    })
    test('a refused write shows the stored value', () => {
        expect(got.refusedDay).toEqual({ before: '1', after: '1', tried: true })
    })
})
