import { expect, test } from 'bun:test'
import { runPool } from './poolSize'

const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`)

/** Tabs a sweep opens and closes, with the most ever open at once. */
const tabs = () => {
    const open = new Set<number>()
    let made = 0
    const t = {
        open,
        peak: 0,
        prepare: async () => {
            const id = ++made
            open.add(id)
            t.peak = Math.max(t.peak, open.size)
            await Bun.sleep(1)
            return id
        },
        close: async (page: number) => void open.delete(page),
        made: () => made,
    }
    return t
}

test('recycling never holds more tabs open than the pool size', async () => {
    const t = tabs()
    const seen: string[] = []
    await runPool({
        ids: ids(40),
        size: 3,
        recycleEvery: 4,
        prepare: t.prepare,
        close: t.close,
        handle: async (_, id) => void seen.push(id),
    })
    expect(seen.length).toBe(40)
    expect(t.made()).toBeGreaterThan(3)
    expect(t.peak).toBe(3)
    expect(t.open.size).toBe(3)
})

test('a tab that recover replaced is closed', async () => {
    const t = tabs()
    const dead = new Set<number>()
    await runPool({
        ids: ids(6),
        size: 2,
        prepare: t.prepare,
        close: t.close,
        recover: t.prepare,
        handle: async (page, id) => {
            if (id === 's3' && !dead.size) {
                dead.add(page)
                throw new Error('tab died')
            }
        },
    })
    expect(dead.size).toBe(1)
    expect(t.open.has([...dead][0]!)).toBe(false)
    expect(t.open.size).toBe(2)
})

test('a replacement that will not open ends the sweep, naming the item', async () => {
    let opened = 0
    const run = runPool({
        ids: ids(5),
        size: 1,
        recycleEvery: 2,
        prepare: async () => {
            if (opened++) throw new Error('no tab')
            return 1
        },
        close: async () => {},
        handle: async () => {},
        fail: (e, id) => new Error(`${id}: ${(e as Error).message}`),
    })
    await expect(run).rejects.toThrow('s2: no tab')
})
