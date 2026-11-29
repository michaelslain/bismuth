// core/test/trashRestoreSync.test.ts
// a synced base deleted to the trash and restored (to its own path or another) keeps its Google
// sync state keyed to where it ends up, so the next sync updates its events instead of duplicating.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { readManifest, writeManifest, manifestKey } from '../src/gcal/manifest'
import { deleteEntrySynced, moveEntrySynced } from '../src/gcal/moveSynced'

let vault: string
let gcal: string
let prior: string | undefined
beforeEach(() => {
    prior = process.env.BISMUTH_GCAL_DIR
    gcal = tempDir('bismuth-gcal-trash-')
    process.env.BISMUTH_GCAL_DIR = gcal
    vault = tempDir('bismuth-vault-trash-')
})
afterEach(() => {
    if (prior === undefined) delete process.env.BISMUTH_GCAL_DIR
    else process.env.BISMUTH_GCAL_DIR = prior
    rmSync(gcal, { recursive: true, force: true })
    rmSync(vault, { recursive: true, force: true })
})

const synced = {
    links: { g1: { bismuthId: 'row-1' } },
    syncToken: 'tok',
    calendarId: 'cal-1',
}
const seedBase = (rel: string) => {
    mkdirSync(join(vault, rel, '..'), { recursive: true })
    writeFileSync(join(vault, rel), '{"view":"calendar"}\n')
    writeManifest({ bases: { [manifestKey(vault, rel)]: synced } })
}
const keys = () =>
    Object.keys(readManifest().bases).map(k => k.slice(manifestKey(vault, '').length))

test('restoring a trashed synced base to its own path keeps its sync state there', async () => {
    seedBase('cal.base.jsonl')
    const { trashPath } = await deleteEntrySynced(vault, 'cal.base.jsonl')
    expect(existsSync(join(vault, 'cal.base.jsonl'))).toBe(false)
    await moveEntrySynced(vault, trashPath, 'cal.base.jsonl')
    expect(keys()).toEqual(['cal.base.jsonl'])
    expect(readManifest().bases[manifestKey(vault, 'cal.base.jsonl')]).toEqual(synced)
})

test('restoring a trashed synced base to a different path re-keys its sync state there', async () => {
    seedBase('cal.base.jsonl')
    const { trashPath } = await deleteEntrySynced(vault, 'cal.base.jsonl')
    await moveEntrySynced(vault, trashPath, 'moved/cal2.base.jsonl')
    expect(existsSync(join(vault, 'moved/cal2.base.jsonl'))).toBe(true)
    expect(keys()).toEqual(['moved/cal2.base.jsonl'])
    expect(readManifest().bases[manifestKey(vault, 'moved/cal2.base.jsonl')]).toEqual(synced)
})

test('deleting a base with no sync state is a plain trash move and creates no gcal state', async () => {
    mkdirSync(join(vault, 'a'), { recursive: true })
    writeFileSync(join(vault, 'a/plain.base.jsonl'), '{"view":"table"}\n')
    rmSync(gcal, { recursive: true, force: true })
    const { trashPath } = await deleteEntrySynced(vault, 'a/plain.base.jsonl')
    expect(trashPath.startsWith('.trash/')).toBe(true)
    expect(existsSync(join(vault, trashPath))).toBe(true)
    expect(existsSync(gcal)).toBe(false)
})

test('a delete that fails leaves the sync state where it was', async () => {
    seedBase('cal.base.jsonl')
    rmSync(join(vault, 'cal.base.jsonl'))
    await expect(deleteEntrySynced(vault, 'cal.base.jsonl')).rejects.toThrow()
    expect(keys()).toEqual(['cal.base.jsonl'])
})
