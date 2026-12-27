import { afterEach, expect, test } from 'bun:test'
import {
    endClosedMerges,
    endMergeMatch,
    holdMergeMatch,
    mergeMatch,
    mergeMatchById,
    mergesUnderWay,
    moveMergeMatches,
    releaseMergeMatch,
    savingMergeMatch,
    startMergeMatch,
    waitingMerge,
    type MergeClient,
} from './mergeMatches'

const PLAN = { method: 'algorithm' } as unknown as Awaited<ReturnType<MergeClient['pdfMergePlan']>>
const newer = () => new File(['pdf'], 'newer.pdf')
const base64Of = async () => 'cGRm'

/** A server whose plans end when the test says so. */
const server = () => {
    const plans: PromiseWithResolvers<typeof PLAN>[] = []
    const stopped: string[] = []
    const client = {
        pdfMergePlan: () => {
            plans.push(Promise.withResolvers())
            return plans.at(-1)!.promise
        },
        pdfMergeProgress: async () => ({ done: 0, total: 0 }),
        pdfMergeStop: async (id: string) => void stopped.push(id),
    } as unknown as MergeClient
    return { client, plans, stopped }
}
const planned = async (s: ReturnType<typeof server>, n: number) => {
    while (s.plans.length < n) await Bun.sleep(1)
}

const start = (s: ReturnType<typeof server>, file = 'a.pdf', method: 'algorithm' | 'ai' = 'algorithm') => startMergeMatch(file, newer(), method, s.client, base64Of)
const over = async (file: string) => {
    while (!mergeMatch(file)?.outcome) await Bun.sleep(1)
}

afterEach(() => {
    for (const f of ['a.pdf', 'b.pdf', 'd/a.pdf']) endMergeMatch(mergeMatch(f)?.id ?? '')
})

test('a match is under way until its plan is in, then waits to be laid out', async () => {
    const s = server()
    const id = start(s)!
    expect(mergesUnderWay().map(m => m.file)).toEqual(['a.pdf'])
    await planned(s, 1)
    s.plans[0]!.resolve(PLAN)
    await over('a.pdf')
    expect(mergesUnderWay()).toEqual([])
    expect(mergeMatchById(id)?.outcome).toMatchObject({ ok: true, plan: PLAN, data: 'cGRm' })
    // ended already: nothing to stop on the server
    endMergeMatch(id)
    expect(mergeMatch('a.pdf')).toBeUndefined()
    expect(s.stopped).toEqual([])
})

test('a match that fails is not under way and keeps its error', async () => {
    const s = server()
    start(s, 'a.pdf', 'ai')
    await planned(s, 1)
    s.plans[0]!.reject(new Error('logged out'))
    await over('a.pdf')
    expect(mergesUnderWay()).toEqual([])
    expect(mergeMatch('a.pdf')?.outcome).toMatchObject({ ok: false, error: new Error('logged out') })
})

test('a second match of one pdf is refused, and leaves the first as it is', () => {
    const s = server()
    const id = start(s)!
    expect(start(s)).toBeUndefined()
    expect(mergeMatch('a.pdf')?.id).toBe(id)
    expect(s.stopped).toEqual([])
})

test('a stopped match drops its late answer, also when another one started since', async () => {
    const s = server()
    const first = start(s)!
    await planned(s, 1)
    endMergeMatch(first)
    expect(s.stopped).toEqual([first])
    const second = start(s)!
    await planned(s, 2)
    s.plans[0]!.resolve(PLAN)
    await Bun.sleep(5)
    expect(mergeMatchById(second)?.outcome).toBeUndefined()
    // the view of the first one ends or lets go of it late: the second is not touched
    endMergeMatch(first)
    releaseMergeMatch(first)
    expect(mergeMatchById(second)?.held).toBe(true)
    s.plans[1]!.resolve(PLAN)
    await over('a.pdf')
    expect(mergeMatchById(second)?.outcome?.ok).toBe(true)
})

test('stopped while the file is read: no plan is asked for', async () => {
    const s = server()
    endMergeMatch(start(s)!)
    await Bun.sleep(5)
    expect(s.plans.length).toBe(0)
})

test('one view holds a match; another takes it once it is let go, with the sorter as it was left', () => {
    const id = start(server())!
    expect(waitingMerge('a.pdf')).toBeUndefined()
    expect(holdMergeMatch(id)).toBe(false)
    const draft = { staged: [{ key: 'b1', kind: 'blank' as const }], before: [] }
    releaseMergeMatch(id, draft)
    expect(waitingMerge('a.pdf')?.id).toBe(id)
    expect(holdMergeMatch(id)).toBe(true)
    expect(waitingMerge('a.pdf')).toBeUndefined()
    // let go before it was laid out again: what was kept stays
    releaseMergeMatch(id)
    expect(waitingMerge('a.pdf')?.draft).toEqual(draft)
})

test('a match being saved waits for nobody until the save fails', () => {
    const id = start(server())!
    savingMergeMatch(id, true)
    releaseMergeMatch(id)
    expect(waitingMerge('a.pdf')).toBeUndefined()
    expect(holdMergeMatch(id)).toBe(false)
    savingMergeMatch(id, false)
    expect(waitingMerge('a.pdf')?.id).toBe(id)
})

test('closing a PDF ends its match only, and never one a view shows', () => {
    const s = server()
    const a = start(s)!
    const b = start(s, 'b.pdf')!
    endClosedMerges(() => false)
    expect(mergesUnderWay().length).toBe(2)
    releaseMergeMatch(a)
    releaseMergeMatch(b)
    endClosedMerges(f => f === 'b.pdf')
    expect(mergesUnderWay().map(m => m.file)).toEqual(['b.pdf'])
    expect(s.stopped).toEqual([a])
})

test('a match follows its pdf to a new path and is laid out there', async () => {
    const s = server()
    const id = start(s)!
    await planned(s, 1)
    moveMergeMatches(p => (p === 'a.pdf' ? 'd/a.pdf' : p))
    expect(mergeMatch('a.pdf')).toBeUndefined()
    s.plans[0]!.resolve(PLAN)
    await over('d/a.pdf')
    expect(mergeMatch('d/a.pdf')).toMatchObject({ id, file: 'd/a.pdf', outcome: { ok: true } })
})
