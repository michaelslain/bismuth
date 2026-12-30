// Disconnecting while a sync runs: it waits, and leaves nothing of the connection behind.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../helpers'
import { disconnect, status, sync } from '../../src/gcal'
import { SyncLocked } from '../../src/gcal/lock'
import { writeGcalState } from '../../src/gcal/state'

const realFetch = globalThis.fetch
const realDir = process.env.BISMUTH_GCAL_DIR
let dir: string
let vault: string
/** Every request to Google in order, as `<method> <last part of the path>`. */
let asked: string[]
let letListingEnd: () => void
let listingStarted: Promise<void>

const has = (name: string) => existsSync(join(dir, name))
const lock = (pid: number | string) => writeFileSync(join(dir, 'sync.lock'), `${pid} now`)
const start = () => sync(vault, 'cal.base.jsonl', 'primary', 'lastWriteWins', 'UTC')

beforeEach(() => {
    dir = tempDir('bismuth-gcal-disconnect-')
    vault = tempDir('bismuth-vault-')
    process.env.BISMUTH_GCAL_DIR = dir
    writeFileSync(
        join(vault, 'cal.base.jsonl'),
        '{"type":"base","view":"calendar"}\n{"id":"abcde1","title":"A","date":"2026-06-24"}\n',
    )
    writeGcalState({ clientId: 'c', clientSecret: 's', refreshToken: 'r', account: 'nobody@example.invalid' })
    asked = []
    const listing = new Promise<void>(r => (letListingEnd = r))
    let started: () => void
    listingStarted = new Promise<void>(r => (started = r))
    globalThis.fetch = (async (input: any, init: any) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        asked.push(`${method} ${url.pathname.split('/').pop()}`)
        const json = (o: unknown) => new Response(JSON.stringify(o))
        if (url.pathname.endsWith('/token')) return json({ access_token: 't', expires_in: 3600 })
        if (url.pathname.endsWith('/revoke')) return json({})
        if (method === 'GET') {
            started()
            await listing
            return json({ items: [], nextSyncToken: 'v1' })
        }
        return json({ ...JSON.parse(String(init.body)), etag: 'e1', updated: '2026-06-24T00:00:00Z' })
    }) as unknown as typeof fetch
})
afterEach(async () => {
    letListingEnd()
    rmSync(join(dir, 'sync.lock'), { force: true })
    await disconnect().catch(() => {}) // also drops the access token this process holds
    globalThis.fetch = realFetch
    if (realDir === undefined) delete process.env.BISMUTH_GCAL_DIR
    else process.env.BISMUTH_GCAL_DIR = realDir
    rmSync(dir, { recursive: true, force: true })
    rmSync(vault, { recursive: true, force: true })
})

test('a disconnect during a sync waits for its end, then nothing of the connection is left', async () => {
    const running = start()
    await listingStarted
    const gone = disconnect()
    await Bun.sleep(30)
    expect(asked).not.toContain('POST revoke')
    expect(status().connected).toBe(true)
    letListingEnd()
    expect(await running).toMatchObject({ pushedNew: 1, failed: 0 })
    await gone
    expect(asked.at(-1)).toBe('POST revoke')
    expect(readdirSync(dir)).toEqual([])
    // one asked for after it does not run on the token of the old connection
    const before = asked.length
    await expect(start()).rejects.toThrow('not connected')
    expect(asked).toHaveLength(before)
})

test('a sync that fails does not stop the disconnect behind it', async () => {
    writeFileSync(join(vault, 'cal.base.jsonl'), 'not a base')
    const running = start()
    const gone = disconnect()
    await expect(running).rejects.toThrow()
    await gone
    expect(readdirSync(dir)).toEqual([])
})

test('the lock of another process: it waits, and gives up with nothing changed', async () => {
    lock(process.pid)
    writeFileSync(join(dir, 'sync.json'), '{"bases":{}}')
    const before = readFileSync(join(dir, 'state.json'), 'utf8')
    await expect(disconnect(50)).rejects.toBeInstanceOf(SyncLocked)
    expect(asked).toEqual([])
    expect(readFileSync(join(dir, 'state.json'), 'utf8')).toBe(before)
    expect(has('sync.json')).toBe(true)
    const gone = disconnect(5000)
    setTimeout(() => rmSync(join(dir, 'sync.lock')), 50)
    await gone
    expect(readdirSync(dir)).toEqual([])
})

test('the lock of a process that is gone is not waited for', async () => {
    const dead = Bun.spawnSync([process.execPath, '-e', '0']).pid
    lock(dead)
    const t = Date.now()
    await disconnect(5000)
    expect(Date.now() - t).toBeLessThan(2000)
    expect(readdirSync(dir)).toEqual([])
})

test('a sign-in made while the disconnect waits is kept', async () => {
    const running = start()
    await listingStarted
    const gone = disconnect()
    writeGcalState({ refreshToken: 'newer' })
    letListingEnd()
    await running
    await gone
    expect(status().connected).toBe(true)
    expect(asked).not.toContain('POST revoke')
})
