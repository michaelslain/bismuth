import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { holdNote } from '../../src/noteWriteLock'
import { createServer } from '../../src/server'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-jot-routes-run-')

async function withServer(
    files: Record<string, string>,
    run: (jot: (text: unknown, as?: 'owner' | 'agent') => Promise<Response>, vault: string) => Promise<void>,
) {
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    try {
        await run(
            (text, as = 'owner') =>
                (as === 'owner' ? ownerFetch : agentFetch)(`http://localhost:${server.port}/jot`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ text }),
                }),
            vault,
        )
    } finally {
        server.stop(true)
    }
}

test('POST /jot files the text in the note jot.note names', () =>
    withServer(
        { '.settings': 'jot:\n  note: "[[Ideas]]"\n', 'notes/Ideas.md': '# Ideas\n' },
        async (jot, vault) => {
            // Concurrent jots are two separate bullets, neither lost.
            const all = await Promise.all(['one', 'two', 'three'].map(t => jot(t)))
            for (const res of all) expect(await res.json()).toEqual({ path: 'notes/Ideas.md' })
            const text = readFileSync(join(vault, 'notes/Ideas.md'), 'utf8')
            expect(text.startsWith('# Ideas\n- ')).toBe(true)
            expect(text.split('\n').slice(1, 4).sort()).toEqual(['- one', '- three', '- two'])
        },
    ))

test('POST /jot refuses an agent and empty text, writing nothing', () =>
    withServer({}, async (jot, vault) => {
        expect((await jot('x', 'agent')).status).toBe(403)
        expect((await jot('  ')).status).toBe(400)
        expect((await jot(undefined)).status).toBe(400)
        expect(existsSync(join(vault, 'Inbox.md'))).toBe(false)
    }))

test('POST /jot waits for a write of the same note that holds it', () =>
    withServer({ 'Inbox.md': '- old\n' }, async (jot, vault) => {
        let release!: () => void
        // What PUT /file holds while it checks the note and writes it back.
        const save = holdNote(vault, 'Inbox.md', () => new Promise<void>(r => (release = r)))
        const sent = jot('during the save')
        await Bun.sleep(100)
        expect(readFileSync(join(vault, 'Inbox.md'), 'utf8')).toBe('- old\n')
        release()
        await save
        expect((await sent).status).toBe(200)
        expect(readFileSync(join(vault, 'Inbox.md'), 'utf8')).toBe('- old\n- during the save\n')
    }))
