import { afterEach, expect, test } from 'bun:test'
import { httpTransport } from './api'
import { createAtRoot } from './blankDoc'
import { commandDone, commandHeaders, forCommand, keepCommand } from './outsideCommand'

const of = (id: string) => ({ 'X-Bismuth-For': id })
const realFetch = globalThis.fetch
afterEach(() => void (globalThis.fetch = realFetch))

test('what a command makes is marked as its own, and the save of a note never is', () => {
    expect(commandHeaders('/create', { path: 'a.md' })).toEqual({})
    forCommand('c1', () => {
        for (const path of ['/create', '/daily-note', '/tasks/archive']) expect(commandHeaders(path, { path: 'a.md' })).toEqual(of('c1'))
        // the words the person typed are saved as a command closes their tab
        for (const path of ['/file', '/set-properties', '/settings', '/gcal/sync']) expect(commandHeaders(path, { path: 'a.md' })).toEqual({})
    })
    expect(commandHeaders('/create', { path: 'b.md' })).toEqual({})
    expect(commandHeaders('/file', { path: 'a.md' })).toEqual({})
})

test('the text a new base starts with goes with it, once', () => {
    const body = { path: 'x.base.jsonl', kind: 'file' }
    const sent = forCommand('c2', () => commandHeaders('/create', body))
    // refused, as for a name that is taken: what is saved there is the person's
    expect(commandHeaders('/file', { path: 'x.base.jsonl' })).toEqual({})
    commandDone('/create', body, sent)
    expect(commandHeaders('/file', { path: 'y.base.jsonl' })).toEqual({})
    expect(commandHeaders('/file', { path: 'x.base.jsonl' })).toEqual(of('c2'))
    expect(commandHeaders('/file', { path: 'x.base.jsonl' })).toEqual({})
})

test('a command that throws ends, and one that waits is kept for its own steps alone', async () => {
    expect(() => forCommand('c3', () => { throw new Error('no') })).toThrow('no')
    expect(commandHeaders('/create', {})).toEqual({})
    let forIt: ReturnType<typeof keepCommand>
    const running = forCommand('c4', async () => {
        forIt = keepCommand()
        await Promise.resolve()
        expect(commandHeaders('/create', {})).toEqual({})
        return forIt(() => commandHeaders('/create', {}))
    })
    expect(await running).toEqual(of('c4'))
})

test('a drawing made at the top of the vault for a command says so to the server', async () => {
    const asked: [string, string | undefined][] = []
    globalThis.fetch = (async (url: string, init: RequestInit) => {
        asked.push([url, (init.headers as Record<string, string>)['X-Bismuth-For']])
        return new Response('{}')
    }) as unknown as typeof fetch
    const { post } = httpTransport('http://core')
    const make = () =>
        createAtRoot('draw', undefined, {
            entries: async () => [],
            create: (path, kind) => post('/create', { path, kind }),
            open: () => {},
            failed: e => {
                throw e
            },
        })
    const [its, mine] = [forCommand('c5', make), make()]
    await Promise.all([its, mine])
    expect(asked.map(a => a[1]).sort()).toEqual(['c5', undefined])
})
