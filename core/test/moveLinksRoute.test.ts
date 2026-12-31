// `POST /move` and `bismuth move`: the links in other notes follow, and an agent learns nothing of hidden ones.
import { afterAll, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sessions, type ChatSession } from '../src/chat/registry'
import { OWED_DIR, owe, owedMoves } from '../src/linkFix/owedMoves'
import { createServer } from '../src/server'
import { buildDenyPaths } from '../src/visibility'
import { makeVault, tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'
import { sweepTempDirs } from './tempDirs'

process.env.BISMUTH_RUN_DIR = tempDir('move-links-run-')
process.env.BISMUTH_GCAL_DIR = tempDir('move-links-gcal-')
afterAll(sweepTempDirs)

const SECRET = '---\nvisibility: hidden\n---\nTOKEN [[research/Plan]]\n'
const vaultOf = () => makeVault({ 'research/Plan.md': 'plan', 'n.md': 'see [[research/Plan]]\n', 'secret.md': SECRET })
const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8')

async function on(vault: string, run: (move: (as: typeof ownerFetch, from: string, to: string) => Promise<Response>) => Promise<void>) {
    const server = createServer({ vault, port: 0 })
    try {
        await run((as, from, to) =>
            as(`http://localhost:${server.port}/move`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ from, to }),
            }),
        )
    } finally {
        server.stop(true)
    }
}

test('a move by the person rewrites every link, and moving back puts every byte back', async () => {
    const vault = vaultOf()
    await on(vault, async move => {
        const r = await move(ownerFetch, 'research', 'lab')
        expect(await r.json()).toEqual({ links: { notes: ['n.md', 'secret.md'], left: [] } })
        expect(read(vault, 'n.md')).toBe('see [[lab/Plan]]\n')
        expect(read(vault, 'secret.md')).toBe(SECRET.replace('research', 'lab'))
        expect((await move(ownerFetch, 'lab', 'research')).status).toBe(200)
        expect([read(vault, 'n.md'), read(vault, 'secret.md')]).toEqual(['see [[research/Plan]]\n', SECRET])
    })
})

test('a move by an agent does not name a hidden note, and the app has its links follow', async () => {
    const vault = vaultOf()
    await on(vault, async move => {
        const r = await move(agentFetch as typeof ownerFetch, 'research/Plan.md', 'research/Scheme.md')
        expect(r.status).toBe(200)
        const text = await r.text()
        expect(JSON.parse(text)).toEqual({ links: { notes: ['n.md'], left: [] } })
        expect(text).not.toContain('secret')
        expect(read(vault, 'n.md')).toBe('see [[research/Scheme]]\n')
        const followed = SECRET.replace('Plan', 'Scheme')
        for (let i = 0; i < 200 && read(vault, 'secret.md') !== followed; i++) await Bun.sleep(25)
        expect(read(vault, 'secret.md')).toBe(followed)
        for (let i = 0; i < 200 && owedMoves(vault).length; i++) await Bun.sleep(25)
        expect(readdirSync(join(vault, OWED_DIR))).toEqual([])
    })
})

test('a move an agent made while the app was closed is finished when it opens', async () => {
    const vault = vaultOf()
    writeFileSync(join(vault, 'research/Scheme.md'), 'plan')
    rmSync(join(vault, 'research/Plan.md'))
    await owe(vault, [{ from: 'research/Plan.md', to: 'research/Scheme.md', channel: 'chat' }])
    const followed = SECRET.replace('Plan', 'Scheme')
    await on(vault, async () => {
        for (let i = 0; i < 200 && read(vault, 'secret.md') !== followed; i++) await Bun.sleep(25)
        expect(read(vault, 'secret.md')).toBe(followed)
        // a note the agent could read is its own to do
        expect(read(vault, 'n.md')).toBe('see [[research/Plan]]\n')
    })
})

test('a refused move answers its error and changes no link', async () => {
    const vault = vaultOf()
    await on(vault, async move => {
        expect((await move(ownerFetch, 'research/Plan.md', 'n.md')).status).toBe(409)
        expect(read(vault, 'n.md')).toBe('see [[research/Plan]]\n')
        expect(existsSync(join(vault, 'research/Plan.md'))).toBe(true)
    })
})

test('an open chat knows that a hidden note moved as soon as it has, before any link follows', async () => {
    const vault = vaultOf()
    writeFileSync(join(vault, 'n.md'), 'see [[secret]]\n')
    // what the vault held as the chat was told, each time
    const told: [isMoved: boolean, links: string][] = []
    const session = { id: 'open', cwd: vault, deniedEntries: await buildDenyPaths(vault, 'chat') }
    Object.defineProperty(session, 'visibilityDirty', { set: () => void told.push([!existsSync(join(vault, 'secret.md')) && existsSync(join(vault, 'kept.md')), read(vault, 'n.md')]) })
    sessions.set('open', session as unknown as ChatSession)
    try {
        await on(vault, async move => {
            expect((await move(ownerFetch, 'secret.md', 'kept.md')).status).toBe(200)
            expect(told[0]).toEqual([true, 'see [[secret]]\n'])
            expect(read(vault, 'n.md')).toBe('see [[kept]]\n')
        })
    } finally {
        sessions.delete('open')
    }
})
