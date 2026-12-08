import { describe, expect, test } from 'bun:test'
import type { ModViewContent, ModViewSource, ModViewTarget } from '../../../core/src/mods/types'
import { watchView } from './modView'

const target: ModViewTarget = { modId: 'm', kind: 'page', viewId: 'p' }

function source() {
    const waiting: { res(c: ModViewContent): void; rej(): void }[] = []
    const refreshers = new Set<() => void>()
    const s: ModViewSource = {
        render: () => new Promise((res, rej) => waiting.push({ res, rej: () => rej(new Error('x')) })),
        action: () => {},
        run: () => {},
        onRefresh: (_t, cb) => {
            refreshers.add(cb)
            return () => refreshers.delete(cb)
        },
    }
    return { s, waiting, refreshers }
}
const tick = () => new Promise(r => setTimeout(r, 0))

describe('watchView', () => {
    test('draws, redraws on refresh, and an older answer never wins', async () => {
        const { s, waiting, refreshers } = source()
        const seen: (ModViewContent | null)[] = []
        const stop = watchView(s, target, c => seen.push(c))
        for (const cb of refreshers) cb()
        waiting[1]!.res({ html: 'new' })
        waiting[0]!.res({ html: 'old' })
        await tick()
        expect(seen).toEqual([{ html: 'new' }])
        stop()
        expect(refreshers.size).toBe(0)
    })

    test('a failed render reports null, and nothing lands after stop', async () => {
        const { s, waiting } = source()
        const seen: (ModViewContent | null)[] = []
        const stop = watchView(s, target, c => seen.push(c))
        waiting[0]!.rej()
        await tick()
        expect(seen).toEqual([null])
        stop()
    })
})
