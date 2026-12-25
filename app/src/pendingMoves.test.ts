import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { api, apiBase, httpTransport, setTransport, type Transport } from './api'
import { moveOpen, moveOver } from './pendingMoves'

const originalBase = apiBase()
const g = globalThis as { window?: unknown }
const originalWindow = g.window
let told: { from: string; to: string; failed?: boolean; asked?: unknown }[] = []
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
        expect(told).toEqual([{ from: 'a', to: 'b/a', asked: { from: 'a', to: 'b/a' } }])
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
        expect(told[1]).toEqual({ from: 'b/a', to: 'a', failed: true, asked: { from: 'a', to: 'b/a' } })
        expect(core.asked).toEqual(['write a/s.sheet'])
    })
})

describe('the tags note and the ink of a file that moves', () => {
    const rename = (from: string, to: string) => moveOpen(from, to, () => api.move(from, to))

    test('wait for it, and other names do not', async () => {
        const core = slowMove()
        const moving = rename('a.png', 'b.png')
        const all = Promise.all([api.read('b.png.md'), api.read('b.png.draw')])
        await api.read('b.md')
        expect(core.asked).toEqual(['read /file?path=b.md'])
        core.land()
        await Promise.all([moving, all])
        expect(core.asked).toHaveLength(3)
    })

    test('a drawing beside a folder of its name is no part of it', async () => {
        const core = slowMove()
        const moving = rename('a', 'b')
        await api.read('b.draw')
        core.land()
        await moving
    })

    test('a save that follows lands on the old name when the move fails', async () => {
        const core = slowMove()
        const moving = rename('a.png', 'b.png')
        const save = api.writeCheckedFollowing('b.png.md', 'x', '')
        core.fail(new Error('no'))
        await expect(moving).rejects.toThrow('no')
        await save
        expect(core.asked).toEqual(['save a.png.md'])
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

    test('goes on to where the old folder was sent, when its own move fails', async () => {
        const own = go('a/s.sheet', 'b/s.sheet')
        const folder = go('a', 'c')
        const write = api.write('b/s.sheet', 'x')
        answers.a!.land()
        await folder
        answers['a/s.sheet']!.fail()
        await Promise.all([own, write])
        expect(log).toEqual(['landed a', 'write c/s.sheet'])
        // and the tab goes there too, not to the folder that is gone
        expect(told.at(-1)).toMatchObject({ from: 'b/s.sheet', to: 'c/s.sheet', failed: true })
    })

    test('the same, asked for once the folder has already gone', async () => {
        const own = go('a/s.sheet', 'b/s.sheet')
        const folder = go('a', 'c')
        answers.a!.land()
        await folder
        const write = api.write('b/s.sheet', 'x')
        answers['a/s.sheet']!.fail()
        await Promise.all([own, write])
        expect(log).toEqual(['landed a', 'write c/s.sheet'])
    })

    test('a folder that was refused too keeps the sheet where it was', async () => {
        const own = go('a/s.sheet', 'b/s.sheet')
        const folder = go('a', 'c')
        const write = api.write('b/s.sheet', 'x')
        answers['a/s.sheet']!.fail()
        await own
        answers.a!.fail()
        await Promise.all([folder, write])
        expect(log).toEqual(['write a/s.sheet'])
        expect(told.slice(-2)).toMatchObject([{ to: 'c/s.sheet' }, { from: 'c', to: 'a', failed: true }])
    })

    test('a file that takes the folder name after it does not draw the write along', async () => {
        const own = go('a/s.sheet', 'b/s.sheet')
        const away = go('c', 'd')
        const folder = go('a', 'c')
        const write = api.write('b/s.sheet', 'x')
        answers['a/s.sheet']!.fail()
        answers.c!.land()
        answers.a!.land()
        await Promise.all([own, away, folder, write])
        expect(log.at(-1)).toBe('write c/s.sheet')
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
