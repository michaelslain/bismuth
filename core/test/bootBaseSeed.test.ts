// core/test/bootBaseSeed.test.ts
//
// The boot seed of the base index is an async listing + bounded reads, not a sync scan inline in
// createServer. An event that lands before the seed does is a first sighting (structural: tree +
// graph dirty), the same rule createPresenceTracker applies to the other files; once the seed has
// landed, a write to a known base is content-only again.
import { test, expect } from 'bun:test'
import {
    appendFileSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createBaseIndex } from '../src/server/baseIndex'
import { extractFingerprint, type Fingerprint } from '../src/changeClassifier'
import { createServer } from '../src/server'
import { makeSampleVault } from './helpers'
import { openVaultEvents, WATCH_TEST_TIMEOUT_MS } from './support/vaultEvents'
import { tempDir } from './tempDirs'

const BASE = (icon: string, rows = '') => `{"view":"table","icon":"${icon}"}\n${rows}`

function setup(files: Record<string, string>, beforeSeed?: () => Promise<void>) {
    const vault = tempDir('boot-base-seed-')
    for (const [rel, body] of Object.entries(files)) writeFileSync(join(vault, rel), body)
    const index = createBaseIndex({
        vault,
        startedMs: Date.now() + 60_000, // every file on disk predates the boot
        stat: rel => {
            try {
                const st = statSync(join(vault, rel))
                return { exists: true, bornMs: st.birthtimeMs || st.ctimeMs }
            } catch {
                return { exists: false, bornMs: 0 }
            }
        },
        beforeSeed,
    })
    const read = async (rel: string): Promise<Fingerprint | null> => {
        try {
            return extractFingerprint(readFileSync(join(vault, rel), 'utf8'))
        } catch {
            return null
        }
    }
    return { vault, index, read, done: () => rmSync(vault, { recursive: true, force: true }) }
}

test('an event before the seed lands is a first sighting: structural, like a create', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    const { index, read, vault, done } = setup({ 'a.base.jsonl': BASE('x') }, () => gate)
    try {
        const seeding = index.seed()
        // The seed has not listed anything yet, so a base already on disk is unknown.
        writeFileSync(join(vault, 'a.base.jsonl'), BASE('x', '{"n":1}\n'))
        expect(await index.isStructural('a.base.jsonl', read)).toBe(true)
        release()
        await seeding
        // Same downstream result a never-seen base gets after the seed (a create): structural.
        writeFileSync(join(vault, 'b.base.jsonl'), BASE('y'))
        expect(await index.isStructural('b.base.jsonl', read)).toBe(true)
        // The pre-seed sighting recorded a.base.jsonl, so it is a known base from here on.
        expect(await index.isStructural('a.base.jsonl', read)).toBe(false)
    } finally {
        done()
    }
})

test('after the seed an existing base is content-only: rows dirty nothing, an icon change dirties the tree', async () => {
    const { index, read, vault, done } = setup({ 'a.base.jsonl': BASE('x') })
    try {
        await index.seed()
        writeFileSync(join(vault, 'a.base.jsonl'), BASE('x', '{"n":1}\n'))
        expect(await index.isStructural('a.base.jsonl', read)).toBe(false)
        expect(await index.classifyEdits(['a.base.jsonl'], read)).toEqual({
            graph: false,
            tree: false,
        })
        writeFileSync(join(vault, 'a.base.jsonl'), BASE('z', '{"n":1}\n'))
        expect(await index.classifyEdits(['a.base.jsonl'], read)).toEqual({
            graph: false,
            tree: true,
        })
    } finally {
        done()
    }
})

test('a delete of a seeded base is structural, and so is its recreation', async () => {
    const { index, read, vault, done } = setup({ 'a.base.jsonl': BASE('x') })
    try {
        await index.seed()
        rmSync(join(vault, 'a.base.jsonl'))
        expect(await index.isStructural('a.base.jsonl', read)).toBe(true)
        writeFileSync(join(vault, 'a.base.jsonl'), BASE('x'))
        expect(await index.isStructural('a.base.jsonl', read)).toBe(true)
    } finally {
        done()
    }
})

test('a vault that cannot be listed seeds empty instead of rejecting', async () => {
    const { index, read, done } = setup({}, () => Promise.reject(new Error('boom')))
    try {
        await index.seed()
        expect(await index.isStructural('a.base.jsonl', read)).toBe(true)
    } finally {
        done()
    }
})

test('a base write that lands before the seed publishes dirty graph + tree over SSE', async () => {
    const { vault, memory } = await makeSampleVault()
    writeFileSync(join(vault, 'a.base.jsonl'), BASE('x'))
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    const server = createServer({ vault, memory, port: 0, beforeBaseSeed: () => gate })
    const base = `http://localhost:${server.port}`
    try {
        const events = await openVaultEvents(base, vault, memory)
        const from = await events.quiesce()
        // The seed is still held, so a.base.jsonl is an unknown base: a first sighting.
        appendFileSync(join(vault, 'a.base.jsonl'), '{"n":1}\n')
        const frame = await events.waitForPath('a.base.jsonl', from)
        expect(frame.dirty).toEqual({ graph: true, tree: true })
        await events.close()
    } finally {
        release()
        server.stop(true)
    }
}, WATCH_TEST_TIMEOUT_MS)
