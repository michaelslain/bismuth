import { expect, test } from 'bun:test'
import { realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { allowAlways, outsideWritesFile } from '../../src/outsideWriteStore'
import { createServer } from '../../src/server'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-outside-routes-run-')

test('POST /outside-write answers the owner alone, and only for the place the command found', async () => {
    const vault = makeVault({ 'a.md': 'a' })
    const out = realpathSync(tempDir('outside-'))
    symlinkSync(out, join(vault, 'Away'))
    const server = createServer({ vault, port: 0 })
    const url = `http://localhost:${server.port}/outside-write`
    const asks = { path: 'Away/x.md', landing: join(out, 'x.md'), replaces: false, args: ['jot', 'x'], cwd: '/v', words: 1 }
    const post = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const answer = async (body: unknown) => ((await (await ownerFetch(url, post(body))).json()) as { answer: string }).answer
    try {
        expect((await fetch(url, post(asks))).status).toBe(401)
        expect((await agentFetch(url, post(asks))).status).toBe(403)
        expect((await ownerFetch(url, post({ ...asks, cwd: undefined }))).status).toBe(400)
        expect(await answer(asks)).toBe('nobody')
        allowAlways(realpathSync(vault), out, true)
        expect(await answer(asks)).toBe('allow')
        expect(await answer({ ...asks, path: join(out, 'x.md') })).toBe('allow')
        expect(await answer({ ...asks, landing: join(out, 'y.md') })).toBe('moved')
        expect(await answer({ ...asks, path: 'a.md', landing: join(realpathSync(vault), 'a.md') })).toBe('moved')
    } finally {
        server.stop(true)
        rmSync(outsideWritesFile(), { force: true })
    }
})
