// POST /import/anki, the app's side of the Anki import, over a package Anki itself wrote. What each
// part of a deck becomes is cli/test/importAnki.test.ts's subject; here: the dry run writes nothing,
// the import lands and is announced, refusals reach the dialog as their own words, owner only.
import { afterAll, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { runAnkiImport } from '../../src/ankiImportRunner'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-anki-run-')
const FILE = join(import.meta.dir, '..', 'ankiImport', 'fixtures', 'fsrs-latest.apkg')

const vault = makeVault({ 'note.md': 'hi' })
const server = createServer({ vault, port: 0 })
afterAll(() => server.stop(true))
const base = `http://localhost:${server.port}`
const post = (body: unknown, send: typeof ownerFetch = ownerFetch) =>
    send(`${base}/import/anki`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
const version = async () => ((await (await ownerFetch(`${base}/version`)).json()) as { version: number }).version

test('only the app may ask: the route reads a path outside the vault', async () => {
    expect((await post({ file: FILE, dryRun: true }, agentFetch)).status).toBe(403)
})

test('a dry run lists the decks and writes nothing; the import then writes exactly those', async () => {
    const plan = await (await post({ file: FILE, dryRun: true })).json()
    expect(plan.cards).toBeGreaterThan(0)
    expect(existsSync(join(vault, 'Anki'))).toBe(false)

    const before = await version()
    const done = await (await post({ file: FILE })).json()
    expect(done).toEqual(plan)
    for (const d of done.decks)
        expect(readFileSync(join(vault, d.path), 'utf8').trim().split('\n')).toHaveLength(d.cards + 1)
    expect(await version()).toBeGreaterThan(before)
    const tree = (await (await ownerFetch(`${base}/tree`)).json()) as { path: string }[]
    expect(tree.map(t => t.path)).toContain(done.decks[0].path)
})

test('a refusal is a 400 in words the dialog can show, with no command-line hint', async () => {
    for (const [body, want] of [
        [{ file: FILE, into: '.daemon' }, 'Choose another folder.'],
        [{ file: 'deck.apkg' }, 'give the full path'],
        [{ file: '~/no-such-deck.apkg' }, 'file not found'],
        [{ file: import.meta.path }, 'ankiImport.test.ts'],
        [{ file: FILE, into: 5 }, 'into must be a folder'],
        [{ file: FILE, dryRun: 'true' }, 'dryRun must be true or false'],
    ] as const) {
        const r = await post(body)
        const text = await r.text()
        expect(r.status).toBe(400)
        expect(text).toContain(want)
        expect(text).not.toContain('--into')
    }
})

test('a worker that cannot load imports on this thread instead', async () => {
    const r = await runAnkiImport({ file: FILE, vault, into: 'Fallback', dryRun: true }, undefined, join(import.meta.dir, 'no-such-worker.js'))
    expect(r.into).toBe('Fallback')
})
