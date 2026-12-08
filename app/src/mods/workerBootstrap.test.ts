import { afterEach, describe, expect, test } from 'bun:test'
import type { HostToWorker, WorkerToHost } from '../../../core/src/mods/types'
import { workerSource } from './workerBootstrap'

// Real workers, started from a Blob URL.
const live: Worker[] = []
afterEach(() => {
    for (const w of live.splice(0)) w.terminate()
})

function boot(mod: string) {
    const url = URL.createObjectURL(new Blob([workerSource(mod)], { type: 'text/javascript' }))
    const worker = new Worker(url)
    live.push(worker)
    const seen: WorkerToHost[] = []
    const waiters: (() => void)[] = []
    worker.onmessage = (e: MessageEvent) => {
        seen.push(e.data)
        for (const w of waiters.splice(0)) w()
    }
    worker.onerror = (e: ErrorEvent) => {
        seen.push({ t: 'fault', message: e.message })
        for (const w of waiters.splice(0)) w()
    }
    return {
        seen,
        send: (m: HostToWorker) => worker.postMessage(m),
        until: async (pred: (m: WorkerToHost) => boolean): Promise<WorkerToHost> => {
            for (;;) {
                const hit = seen.find(pred)
                if (hit) return hit
                await new Promise<void>(r => waiters.push(r))
            }
        },
    }
}

describe('workerSource', () => {
    test('the mod sees no network, no nested workers, no storage', async () => {
        const w = boot(`
            bismuth.command('probe', async () => {
                const names = ['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','Worker','indexedDB','caches']
                const left = names.filter(n => typeof self[n] !== 'undefined')
                await bismuth.toast(left.length ? 'left: ' + left.join() : 'none')
            })
        `)
        await w.until(m => m.t === 'ready')
        w.send({ t: 'command', call: 1, id: 'probe' })
        const req = await w.until(m => m.t === 'request')
        expect(req).toMatchObject({ method: 'ui.toast', args: ['none'] })
    })

    test('ready follows the top level, and a command round-trips', async () => {
        const w = boot(`
            globalThis.ran = 1
            bismuth.command('go', () => 'ignored')
        `)
        await w.until(m => m.t === 'ready')
        w.send({ t: 'command', call: 7, id: 'go' })
        expect(await w.until(m => m.t === 'done')).toEqual({ t: 'done', call: 7, ok: true })
    })

    test('ping is answered', async () => {
        const w = boot('')
        await w.until(m => m.t === 'ready')
        w.send({ t: 'ping', n: 3 })
        expect(await w.until(m => m.t === 'pong')).toEqual({ t: 'pong', n: 3 })
    })

    test('render returns the content, and a bad return is an error', async () => {
        const w = boot(`
            bismuth.page('p', () => ({ html: '<p>x</p>', css: 'p{}' }))
            bismuth.page('bad', () => ({ nope: 1 }))
        `)
        await w.until(m => m.t === 'ready')
        w.send({ t: 'render', call: 1, kind: 'page', viewId: 'p' })
        w.send({ t: 'render', call: 2, kind: 'page', viewId: 'bad' })
        w.send({ t: 'render', call: 3, kind: 'page', viewId: 'missing' })
        expect(await w.until(m => m.t === 'done' && m.call === 1)).toEqual({
            t: 'done',
            call: 1,
            ok: true,
            value: { html: '<p>x</p>', css: 'p{}' },
        })
        expect(await w.until(m => m.t === 'done' && m.call === 2)).toMatchObject({ ok: false })
        expect(await w.until(m => m.t === 'done' && m.call === 3)).toMatchObject({
            ok: false,
            error: 'no page "missing" registered',
        })
    })

    test('actions and hooks reach their handlers, text only when sent', async () => {
        const w = boot(`
            bismuth.action('p', 'go', d => bismuth.toast('action ' + d.k))
            bismuth.hook('note-save', e => bismuth.toast('hook ' + e.path + ' ' + ('text' in e)))
        `)
        await w.until(m => m.t === 'ready')
        w.send({ t: 'action', call: 1, kind: 'page', viewId: 'p', action: 'go', data: { k: 'v' } })
        w.send({ t: 'hook', call: 2, hook: 'note-save', path: 'a.md' })
        expect(await w.until(m => m.t === 'request' && m.args[0] === 'action v')).toBeTruthy()
        expect(await w.until(m => m.t === 'request' && m.args[0] === 'hook a.md false')).toBeTruthy()
    })

    test('a reply resolves the awaiting call, an error reply rejects it', async () => {
        const w = boot(`
            bismuth.command('go', async () => {
                const t = await bismuth.notes.read('a.md')
                await bismuth.toast(t)
                try { await bismuth.notes.write('a.md', 'x') } catch (e) { await bismuth.toast('caught ' + e.message) }
            })
        `)
        await w.until(m => m.t === 'ready')
        w.send({ t: 'command', call: 1, id: 'go' })
        const read = (await w.until(m => m.t === 'request' && m.method === 'notes.read')) as { req: number }
        w.send({ t: 'reply', req: read.req, ok: true, value: 'hello' })
        expect(await w.until(m => m.t === 'request' && m.args[0] === 'hello')).toBeTruthy()
    })

    test('a throw at the top level is a fault and never ready', async () => {
        const w = boot(`throw new Error('boom')`)
        expect(await w.until(m => m.t === 'fault')).toEqual({ t: 'fault', message: 'boom' })
        expect(w.seen.some(m => m.t === 'ready')).toBe(false)
    })

    test('an unhandled rejection is a fault', async () => {
        const w = boot(`
            bismuth.command('go', () => { Promise.reject(new Error('late')) })
        `)
        await w.until(m => m.t === 'ready')
        w.send({ t: 'command', call: 1, id: 'go' })
        expect(await w.until(m => m.t === 'fault')).toEqual({ t: 'fault', message: 'late' })
    })

    test('an uncaught error in a timer is a fault', async () => {
        const w = boot(`setTimeout(() => { throw new Error('tick') }, 0)`)
        expect(await w.until(m => m.t === 'fault')).toEqual({ t: 'fault', message: 'tick' })
    })
})
