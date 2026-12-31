// Who sends the server a request, by what the system says of the connection, and that the wait for it changes no order.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commandWriter, forRequest, type CommandWriter } from '../src/commandWriter'
import { holderIn, holderListed, inOrder, socketIn, writerOfConnection } from '../src/connectionWriter'
import { recordingEnded, recordingStarted } from '../src/daemonRuns/userWrites'
import { daemonMachineDir } from '../src/vaultRegistry'
import { makeVault } from './helpers'

const it: CommandWriter = { line: [{ pid: 7, group: 7, startedAt: 1 }] }
const other: CommandWriter = { line: [{ pid: 8, group: 8, startedAt: 1 }] }
const gone: CommandWriter = { line: [], isGone: true }

test('the socket of a connection is found by both of its ports', () => {
    const row = (local: string, remote: string, inode: number) => `   0: ${local} ${remote} 01 00000000:00000000 00:00000000 00000000     0        0 ${inode} 1 0000000000000000 20 4 30 10 -1`
    const table = ['  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode', row('0100007F:10E1', '0100007F:C350', 11), row('0100007F:C350', '0100007F:10E1', 12), row('0100007F:C351', '0100007F:10E1', 0)].join('\n')
    expect(socketIn(table, 50000, 4321)).toBe('12')
    expect(socketIn(table, 50001, 4321)).toBeUndefined()
    expect(socketIn('', 50000, 4321)).toBeUndefined()
})

test('so is the process, in what lsof prints', () => {
    const listed = 'p10\nf5\nn127.0.0.1:4321->127.0.0.1:50000\np20\nf6\nn127.0.0.1:50000->127.0.0.1:9\nf7\nn[::1]:50000->[::1]:4321\n'
    expect(holderIn(listed, 50000, 4321)).toBe(20)
    expect(holderIn(listed, 50000, 21)).toBeUndefined()
    expect(holderIn('', 50000, 4321)).toBeUndefined()
})

test('a connection that nobody holds is told from one that lsof does not show', () => {
    const server = 'p10\nf4\nn127.0.0.1:4321\n'
    expect(holderListed(`${server}f5\nn127.0.0.1:4321->127.0.0.1:50000\np20\nf6\nn127.0.0.1:50000->127.0.0.1:4321\n`, 50000, 4321)).toBe(20)
    expect(holderListed(server, 50000, 4321)).toBe('gone')
    // the process of another user is there and not shown, and an lsof that fails shows nothing
    expect(holderListed(`${server}f5\nn127.0.0.1:4321->127.0.0.1:50000\n`, 50000, 4321)).toBeUndefined()
    expect(holderListed('', 50000, 4321)).toBeUndefined()
})

test.skipIf(process.platform === 'win32')('a script that sends a request and hangs up is seen as gone', async () => {
    const found = Promise.withResolvers<CommandWriter | undefined>()
    const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async (req, server) => {
            const client = server.requestIP(req)!.port
            await script.exited
            await Bun.sleep(50)
            found.resolve(await writerOfConnection(client, server.port!))
            return new Response()
        },
    })
    const script = Bun.spawn([process.execPath, '-e', `require('net').connect(${server.port}, '127.0.0.1', function () { this.write('POST / HTTP/1.1\\r\\nHost: x\\r\\nContent-Length: 0\\r\\n\\r\\n', () => setTimeout(() => process.exit(0), 50)) })`])
    try {
        expect(await found.promise).toEqual(gone)
    } finally {
        await server.stop(true)
    }
})

test.skipIf(process.platform === 'win32')('a request is of the process that sends it, and marked once that is gone', async () => {
    let found: CommandWriter | undefined
    const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async (req, server) => {
            found = await writerOfConnection(server.requestIP(req)!.port, server.port!)
            return new Response()
        },
    })
    try {
        const curl = Bun.spawn(['curl', '-sf', '--noproxy', '*', `http://127.0.0.1:${server.port}/`])
        expect(await curl.exited).toBe(0)
        expect(found!.line.slice(0, 2).map(p => p.pid)).toEqual([curl.pid, process.pid])
        expect(await writerOfConnection(1, server.port!)).toEqual(gone)
    } finally {
        await server.stop(true)
    }
})

test('what the system says goes before what a request says of itself, but for the command a window writes for', () => {
    const header = Buffer.from(JSON.stringify(other)).toString('base64')
    const by = (headers: Record<string, string>, sender?: CommandWriter, path = '/create') => forRequest(path, new Headers(headers), id => (id === 'its' ? other : undefined), commandWriter, sender)
    const says: Record<string, string>[] = [{}, { origin: 'http://localhost:1420' }, { 'x-bismuth-writer': header }, { 'x-bismuth-for': 'none' }]
    for (const headers of says) expect(by(headers, it), JSON.stringify(headers)).toEqual(headers.origin ? { ...it, isPage: true } : it)
    expect(by({ 'x-bismuth-for': 'its' }, it)).toEqual(other)
    expect(by({}, it, '/gcal/sync')).toBeUndefined()
    // one that hung up is no command of ours, whatever it says, and a window that closes is the person's
    for (const headers of [{}, { 'x-bismuth-for': 'none' }] as Record<string, string>[]) expect(by(headers, gone)).toEqual(gone)
    expect(by({ 'x-bismuth-writer': header }, gone)).toEqual({ ...other, isGone: true })
    expect(by({ origin: 'http://localhost:1420' }, gone)).toBeUndefined()
    expect(by({ 'x-bismuth-for': 'its' }, gone)).toEqual(other)
    expect(by({}, gone, '/gcal/sync')).toBeUndefined()
    expect(by({ 'x-bismuth-writer': header })).toEqual(other)
    expect(by({ origin: 'http://localhost:1420' })).toBeUndefined()
})

describe('the wait for who sent a request', () => {
    const held = join(daemonMachineDir(), 'held-definitions')
    afterEach(() => rmSync(held, { recursive: true, force: true }))

    test('is only there while a run goes by it', async () => {
        const vault = makeVault({})
        const asked: (CommandWriter | undefined)[] = []
        const ask = () => inOrder()(vault, async () => it, its => void asked.push(its))
        await ask()
        recordingStarted(vault, 'run')
        await ask()
        recordingEnded(vault, 'run')
        await ask()
        mkdirSync(join(held, 'v'), { recursive: true })
        writeFileSync(join(held, 'v', '1.json.kept'), '')
        await ask()
        writeFileSync(join(held, 'v', '2.json'), '')
        await ask()
        expect(asked).toEqual([undefined, it, undefined, undefined, it])
    })

    test('has no request overtake another, also when the run ends meanwhile', async () => {
        const vault = makeVault({})
        const answered = inOrder()
        const order: number[] = []
        const slow = Promise.withResolvers<CommandWriter | undefined>()
        recordingStarted(vault, 'run')
        const first = answered(vault, () => slow.promise, () => void order.push(1))
        const second = answered(vault, async () => it, () => void order.push(2))
        recordingEnded(vault, 'run')
        const third = answered(vault, async () => it, () => void order.push(3))
        await Bun.sleep(20)
        expect(order).toEqual([])
        slow.resolve(undefined)
        await Promise.all([first, second, third])
        expect(order).toEqual([1, 2, 3])
    })
})
