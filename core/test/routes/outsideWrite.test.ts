import { expect, test } from 'bun:test'
import { realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { processChangeAt } from '../../src/definitionFiles'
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
    const place = { path: 'Away/x.md', landing: join(out, 'x.md'), replaces: false }
    const asks = { places: [place], args: ['jot', 'x'], cwd: '/v', words: 1 }
    const at = (...places: object[]) => ({ ...asks, places: places.map(p => ({ ...place, ...p })) })
    const post = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const answer = async (body: unknown) => ((await (await ownerFetch(url, post(body))).json()) as { answer: string }).answer
    try {
        expect((await fetch(url, post(asks))).status).toBe(401)
        expect((await agentFetch(url, post(asks))).status).toBe(403)
        expect((await ownerFetch(url, post({ ...asks, cwd: undefined }))).status).toBe(400)
        for (const places of [undefined, [], 'x', [null], [{ path: 'Away/x.md' }]]) expect((await ownerFetch(url, post({ ...asks, places }))).status).toBe(400)
        expect(await answer(asks)).toBe('nobody')
        allowAlways(realpathSync(vault), out, true)
        expect(await answer(asks)).toBe('allow')
        expect(await answer(at({ path: join(out, 'x.md') }))).toBe('allow')
        expect(await answer(at({ landing: join(out, 'y.md') }))).toBe('moved')
        // one of several that is not allowed yet is asked about, and one that is another place by now stops them all
        const other = join(realpathSync(tempDir('outside-other-')), 'y.md')
        expect(await answer(at({}, { path: other, landing: other }))).toBe('nobody')
        expect(await answer(at({}, { path: other, landing: join(out, 'y.md') }))).toBe('moved')
        expect(await answer(at({ path: 'a.md', landing: join(realpathSync(vault), 'a.md') }))).toBe('moved')
    } finally {
        server.stop(true)
        rmSync(outsideWritesFile(), { force: true })
    }
})

test('POST /process-change answers the owner alone, and only for the process as the command found it', async () => {
    const vault = makeVault({ '.settings': '', '.daemon/processes/p.md': '---\ncommand: echo\nenabled: false\n---\n' })
    const server = createServer({ vault, port: 0 })
    const url = `http://localhost:${server.port}/process-change`
    const asks = { action: 'on', name: 'p', landing: processChangeAt(vault, 'on', 'p').landing, args: ['daemon', 'process', 'toggle', 'p'], cwd: '/v', words: 3 }
    const post = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    try {
        expect((await fetch(url, post(asks))).status).toBe(401)
        expect((await agentFetch(url, post(asks))).status).toBe(403)
        expect((await ownerFetch(url, post({ ...asks, action: 'start' }))).status).toBe(400)
        expect(await (await ownerFetch(url, post(asks))).json()).toEqual({ answer: 'nobody' })
        for (const other of [{ action: 'delete' }, { landing: 'process:on:p:0' }]) expect(await (await ownerFetch(url, post({ ...asks, ...other }))).json()).toEqual({ answer: 'moved' })
        const set = (value: boolean) => ownerFetch(url.replace('/process-change', '/set-setting'), post({ path: ['agents', 'fullAuto'], value }))
        expect((await set(true)).status).toBe(200)
        expect(await (await ownerFetch(url, post(asks))).json()).toEqual({ answer: 'allow' })
        const landing = join(realpathSync(tempDir('outside-')), 'x.md')
        const write = { places: [{ path: landing, landing, replaces: false }], args: ['jot', 'x'], cwd: '/v', words: 1 }
        const outside = async () => (await ownerFetch(url.replace('/process-change', '/outside-write'), post(write))).json()
        expect(await outside()).toEqual({ answer: 'allow' })
        await set(false)
        expect(await outside()).toEqual({ answer: 'nobody' })
    } finally {
        server.stop(true)
        rmSync(outsideWritesFile(), { force: true })
    }
})
