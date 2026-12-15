// app/src/daemon/daemonRunStore.test.ts
import { describe, expect, test } from 'bun:test'
import type { RunView, UndoResult } from '../../../core/src/daemonRuns/types'
import { createDaemonRunStore, NO_SUCH_RUN } from './daemonRunStore'

const view = (over: Partial<RunView> = {}): RunView => ({
    id: 'r1',
    kind: 'cron',
    name: 'weekly-notes',
    startedAt: '2026-12-14T10:00:00.000Z',
    endedAt: '2026-12-14T10:01:00.000Z',
    files: [1, 2, 3, 4].map(i => ({
        area: 'vault' as const,
        path: `n${i}.md`,
        change: 'edited' as const,
        added: 1,
        removed: 0,
        hunks: [],
    })),
    others: [],
    ...over,
})

const settle = () => new Promise(r => setTimeout(r, 0))

function setup(
    opts: {
        left?: UndoResult['left']
        fail?: Error
        /** The view after the put back; default is a put back run. */
        after?: Partial<RunView>
        /** The reload after the call fails. */
        reloadFails?: boolean
    } = {},
) {
    let current: RunView | null = view()
    const calls: string[] = []
    const toasts: { msg: string; undo: () => Promise<void> }[] = []
    const fails: string[] = []
    const plain: string[] = []
    let reloadFails = false
    const store = createDaemonRunStore({
        api: {
            daemonRun: async id => {
                calls.push(`run ${id}`)
                if (reloadFails) throw new Error('Failed to fetch')
                if (!current) throw new Error(NO_SUCH_RUN)
                return current
            },
            undoDaemonRun: async id => {
                calls.push(`undo ${id}`)
                if (opts.fail) throw opts.fail
                current = view({ undoneAt: 'now', ...opts.after })
                reloadFails = opts.reloadFails ?? false
                return { changed: [], already: [], left: opts.left ?? [] }
            },
            redoDaemonRun: async id => {
                calls.push(`redo ${id}`)
                current = view()
                return { changed: [], already: [], left: [] }
            },
        },
        toastUndo: (msg, undo) => toasts.push({ msg, undo }),
        toast: msg => plain.push(msg),
        toastFail: (msg: string) => fails.push(msg),
    })
    return { store, calls, toasts, plain, fails, drop: () => (current = null), heal: () => (reloadFails = false) }
}

describe('daemonRunStore', () => {
    test('a finished run is fetched once', async () => {
        const { store, calls } = setup()
        expect(store.view('r1')).toBeUndefined()
        store.load('r1')
        store.load('r1')
        await settle()
        store.load('r1')
        expect(calls).toEqual(['run r1'])
        expect(store.view('r1')?.files.length).toBe(4)
    })

    test('a 404 is null; a network failure is not cached', async () => {
        const a = setup()
        a.drop()
        a.store.load('r1')
        await settle()
        expect(a.store.view('r1')).toBeNull()
        let ok = false
        const store = createDaemonRunStore({
            api: {
                daemonRun: async () => {
                    if (!ok) throw new Error('Failed to fetch')
                    return view()
                },
                undoDaemonRun: async () => ({ changed: [], already: [], left: [] }),
                redoDaemonRun: async () => ({ changed: [], already: [], left: [] }),
            },
            toastUndo: () => {},
            toast: () => {},
            toastFail: () => {},
        })
        store.load('r1')
        await settle()
        expect(store.view('r1')).toBeUndefined()
        ok = true
        store.load('r1')
        await settle()
        expect(store.view('r1')?.id).toBe('r1')
    })

    test('a live run reloads on refreshLive, a finished one does not', async () => {
        const { store, calls } = setup()
        store.load('r1')
        await settle()
        store.refreshLive()
        await settle()
        expect(calls).toEqual(['run r1'])
    })

    test('a live run is fetched again by refreshLive', async () => {
        let n = 0
        const store = createDaemonRunStore({
            api: {
                daemonRun: async () => view({ endedAt: n++ > 1 ? 'x' : undefined }),
                undoDaemonRun: async () => ({ changed: [], already: [], left: [] }),
                redoDaemonRun: async () => ({ changed: [], already: [], left: [] }),
            },
            toastUndo: () => {},
            toast: () => {},
            toastFail: () => {},
        })
        store.load('r1')
        await settle()
        store.refreshLive()
        await settle()
        store.refreshLive()
        await settle()
        store.refreshLive()
        await settle()
        expect(n).toBe(3)
        expect(store.view('r1')?.endedAt).toBe('x')
    })

    test('put back toasts, reloads the view, and its undo is a redo', async () => {
        const { store, calls, toasts } = setup()
        store.load('r1')
        await settle()
        store.putBack('r1')
        await settle()
        expect(calls).toEqual(['run r1', 'undo r1', 'run r1'])
        expect(store.view('r1')?.undoneAt).toBe('now')
        expect(toasts.map(t => t.msg)).toEqual(['put back 4 files'])
        await toasts[0].undo()
        expect(calls.slice(-2)).toEqual(['redo r1', 'run r1'])
        expect(store.view('r1')?.undoneAt).toBeUndefined()
        expect(toasts.length).toBe(1)
    })

    test('left files are counted in the toast and kept', async () => {
        const left: UndoResult['left'] = [{ path: 'n1.md', reason: 'conflict' }]
        const { store, toasts } = setup({ left })
        store.load('r1')
        await settle()
        store.putBack('r1')
        await settle()
        expect(toasts[0].msg).toBe('put back 3 of 4 files')
        expect(store.left('r1')).toEqual(left)
    })

    test('redo toasts and its undo puts back again', async () => {
        const { store, calls, toasts } = setup()
        store.load('r1')
        await settle()
        store.putBack('r1')
        await settle()
        store.redo('r1')
        await settle()
        expect(toasts.map(t => t.msg)).toEqual(['put back 4 files', 'brought back 4 files'])
        await toasts[1].undo()
        expect(calls.filter(c => c.startsWith('undo')).length).toBe(2)
    })

    test('a failed put back says why and leaves the run usable', async () => {
        const { store, fails, toasts } = setup({ fail: new Error('already put back') })
        store.load('r1')
        await settle()
        store.putBack('r1')
        await settle()
        expect(fails).toEqual(["couldn't put back // already put back"])
        expect(toasts.length).toBe(0)
        expect(store.busy('r1')).toBe(false)
    })

    test('busy while a put back runs', async () => {
        const { store } = setup()
        store.load('r1')
        await settle()
        store.putBack('r1')
        expect(store.busy('r1')).toBe(true)
        await settle()
        expect(store.busy('r1')).toBe(false)
    })

    test('a put back that left every file toasts without an undo', async () => {
        const left: UndoResult['left'] = [1, 2, 3, 4].map(i => ({
            path: `n${i}.md`,
            reason: 'edited' as const,
        }))
        const { store, toasts, plain } = setup({ left, after: { undoneAt: undefined } })
        store.load('r1')
        await settle()
        store.putBack('r1')
        await settle()
        expect(toasts).toEqual([])
        expect(plain).toEqual(['put back 0 of 4 files'])
    })

    test('a put back whose reload failed still toasts success, and the row recovers', async () => {
        const { store, toasts, fails, heal } = setup({ reloadFails: true })
        store.load('r1')
        await settle()
        store.putBack('r1')
        await settle()
        expect(fails).toEqual([])
        expect(toasts.map(t => t.msg)).toEqual(['put back 4 files'])
        expect(store.busy('r1')).toBe(false)
        heal()
    })

    test('a row whose load failed is fetched again by refreshLive', async () => {
        let ok = false
        const store = createDaemonRunStore({
            api: {
                daemonRun: async () => {
                    if (!ok) throw new Error('Failed to fetch')
                    return view()
                },
                undoDaemonRun: async () => ({ changed: [], already: [], left: [] }),
                redoDaemonRun: async () => ({ changed: [], already: [], left: [] }),
            },
            toastUndo: () => {},
            toast: () => {},
            toastFail: () => {},
        })
        store.load('r1')
        await settle()
        expect(store.view('r1')).toBeUndefined()
        ok = true
        store.refreshLive()
        await settle()
        expect(store.view('r1')?.id).toBe('r1')
    })

    test('left comes from the view, so a reload keeps it', async () => {
        const left: UndoResult['left'] = [{ path: 'n2.md', reason: 'moved' }]
        const { store } = setup({ after: { left } })
        store.load('r1')
        await settle()
        store.putBack('r1')
        await settle()
        expect(store.left('r1')).toEqual(left)
    })
})
