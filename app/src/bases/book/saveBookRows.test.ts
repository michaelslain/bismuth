import { describe, expect, test } from 'bun:test'
import { saveBookRows, type BookRowWrites, type Staged } from './saveBookRows'

const recorder = (landed: string[] = ['x.png']) => {
    const calls: string[] = []
    const writes: BookRowWrites = {
        rowDelete: async (b, i, was) => void calls.push(`delete ${b} ${i} ${was.page}`),
        rowReorder: async (b, f, t, was) => void calls.push(`move ${b} ${f}>${t} ${was?.page ?? 'new'}`),
        intake: async (f, b) => {
            calls.push(`intake ${b} ${f.name}`)
            return landed
        },
    }
    return { calls, writes }
}
// four page rows stored at positions 0..3, one page each
const source = {
    rows: () => [0, 1, 2, 3].map(index => ({ index, note: { page: `p${index}` } })),
    refs: () => [{ rowIndex: 0 }, { rowIndex: 1 }, { rowIndex: 2 }, { rowIndex: 3 }],
}
const page = (at: number): Staged => ({ key: `p${at}`, kind: 'page', at })

describe('saveBookRows', () => {
    test('deletes the removed rows last first, then moves the rest into order', async () => {
        const { calls, writes } = recorder()
        await saveBookRows('b.base.jsonl', [page(3), page(0), page(2)], source, writes)
        expect(calls).toEqual(['delete b.base.jsonl 1 p1', 'move b.base.jsonl 2>0 p3'])
    })

    test('a dropped file lands, then takes its place in the new order', async () => {
        const { calls, writes } = recorder()
        const file = new File([''], 'x.png')
        await saveBookRows('b', [{ key: 'f1', kind: 'file', file }, page(0), page(1), page(2), page(3)], source, writes)
        expect(calls).toEqual(['intake b x.png', 'move b 4>0 new'])
    })

    test('a rejected file leaves the order alone', async () => {
        const { calls, writes } = recorder([])
        const file = new File([''], 'x.png')
        await saveBookRows('b', [page(0), { key: 'f1', kind: 'file', file }, page(1), page(2), page(3)], source, writes)
        expect(calls).toEqual(['intake b x.png'])
    })
})
