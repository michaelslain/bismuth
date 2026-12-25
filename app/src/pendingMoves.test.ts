import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { api, apiBase, httpTransport, setTransport, type Transport } from './api'
import { moveOpen, moveOver } from './pendingMoves'

const originalBase = apiBase()
const g = globalThis as { window?: unknown }
const originalWindow = g.window
let told: { from: string; to: string; failed?: boolean }[] = []
let onTold: () => void = () => {}

beforeEach(() => {
    told = []
    onTold = () => {}
    g.window = { dispatchEvent: (e: CustomEvent) => (told.push(e.detail), onTold(), true) }
})
afterEach(() => {
    g.window = originalWindow
    setTransport(httpTransport(originalBase))
})

/** A core whose `/move` answers when the test says so. */
function slowMove() {
    let land!: () => void
    let fail!: (e: Error) => void
    const asked: string[] = []
    const answer = new Promise<Response>((resolve, reject) => {
        land = () => resolve(new Response('{}'))
        fail = reject
    })
    setTransport({
        post: () => answer,
        getText: async (url: string) => (asked.push(`read ${decodeURIComponent(url)}`), 'text'),
        writeFileChecked: async (path: string) => (asked.push(`save ${path}`), { conflict: false as const }),
        put: async (_: string, body: { path: string }) => (asked.push(`write ${body.path}`), new Response('{}')),
    } as unknown as Transport)
    return { land, fail, asked }
}
const soon = () => new Promise(resolve => setTimeout(resolve, 5))
const move = () => moveOpen('a', 'b/a', () => api.move('a', 'b/a'))

describe('a move that has not landed', () => {
    test('holds reads and saves under the new path until it lands', async () => {
        const core = slowMove()
        const moving = move()
        const all = Promise.all([api.read('b/a/n.md'), api.writeChecked('b/a/n.md', 'x', 'y'), api.write('b/a/m.md', 'x')])
        await soon()
        expect(core.asked).toEqual([])
        core.land()
        await Promise.all([moving, all])
        expect(core.asked).toEqual(['read /file?path=b/a/n.md', 'save b/a/n.md', 'write b/a/m.md'])
        expect(moveOver('b/a/n.md')).toBeUndefined()
        expect(told).toEqual([{ from: 'a', to: 'b/a' }])
    })

    test('holds a read made while the tabs are being told', async () => {
        const core = slowMove()
        let read: Promise<string> | undefined
        onTold = () => (read ??= api.read('b/a/n.md'))
        const moving = move()
        await soon()
        expect(core.asked).toEqual([])
        core.land()
        await moving
        expect(await read).toBe('text')
    })

    test('holds nothing elsewhere', async () => {
        const core = slowMove()
        const moving = move()
        expect(await api.read('b/ab.md')).toBe('text')
        core.land()
        await moving
    })

    test('sends the tabs back when it fails, and a held write lands where the file stayed', async () => {
        const core = slowMove()
        const moving = move()
        const write = api.write('b/a/s.sheet', 'x')
        core.fail(new Error('taken'))
        await expect(moving).rejects.toThrow('taken')
        await write
        expect(told[1]).toEqual({ from: 'b/a', to: 'a', failed: true })
        expect(core.asked).toEqual(['write a/s.sheet'])
    })
})

describe('a held write when moves overlap', () => {
    let log: string[]
    let answers: Record<string, { land: () => void; fail: () => void }>
    const go = (from: string, to: string) => moveOpen(from, to, () => api.move(from, to)).catch(() => {})
    beforeEach(() => {
        log = []
        answers = {}
        setTransport({
            post: (_: string, b: { from: string }) =>
                new Promise((resolve, reject) => {
                    answers[b.from] = {
                        land: () => (log.push(`landed ${b.from}`), resolve(new Response('{}'))),
                        fail: () => reject(new Error('no')),
                    }
                }),
            put: async (_: string, b: { path: string }) => (log.push(`write ${b.path}`), new Response('{}')),
        } as unknown as Transport)
    })

    test('waits for the earlier move when the later one fails first', async () => {
        const first = go('a', 'b')
        const back = go('b', 'a')
        const write = api.write('a/s.sheet', 'x')
        answers.b!.fail()
        await back
        await soon()
        expect(log).toEqual([])
        answers.a!.land()
        await Promise.all([first, write])
        expect(log).toEqual(['landed a', 'write b/s.sheet'])
    })

    test('stays with a move that landed when an earlier one fails', async () => {
        const outer = go('a', 'b/a')
        const inner = go('c', 'b/a/c')
        const write = api.write('b/a/c/s.sheet', 'x')
        answers.c!.land()
        await inner
        answers.a!.fail()
        await Promise.all([outer, write])
        expect(log).toEqual(['landed c', 'write b/a/c/s.sheet'])
    })

    test('follows a move asked for after it', async () => {
        const first = go('a', 'b')
        const write = api.write('b/s.sheet', 'x')
        const second = go('b', 'c')
        answers.a!.land()
        await first
        await soon()
        expect(log).toEqual(['landed a'])
        answers.b!.land()
        await Promise.all([second, write])
        expect(log).toEqual(['landed a', 'landed b', 'write c/s.sheet'])
    })
})
