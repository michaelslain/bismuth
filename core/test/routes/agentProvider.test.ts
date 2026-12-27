// The /agents/provider routes on a real core, with a stand-in `goose` on PATH and its config folder in a
// temp dir. Nothing here asks the network: the newest version is only looked up with `latest=1`.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { registerWindow, resetUiControl, resolveReply } from '../../src/uiControl'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

const dir = tempDir('agent-provider-')
const saved = { PATH: process.env.PATH, GOOSE_PATH_ROOT: process.env.GOOSE_PATH_ROOT }
let server: ReturnType<typeof createServer>
let base: string
beforeAll(() => {
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin/goose'), '#!/bin/sh\necho " 1.24.0"\n')
    chmodSync(join(dir, 'bin/goose'), 0o755)
    process.env.PATH = `${join(dir, 'bin')}:${process.env.PATH}`
    process.env.GOOSE_PATH_ROOT = dir
    server = createServer({ vault: makeVault({ 'note.md': '# note\n' }), port: 0 })
    base = `http://localhost:${server.port}`
})
afterAll(() => {
    server.stop(true)
    resetUiControl()
    process.env.PATH = saved.PATH
    if (saved.GOOSE_PATH_ROOT === undefined) delete process.env.GOOSE_PATH_ROOT
    else process.env.GOOSE_PATH_ROOT = saved.GOOSE_PATH_ROOT
})
const post = (path: string, body: unknown, f: typeof ownerFetch = ownerFetch) =>
    f(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

test('a provider reports its version, its file and no newest version unasked', async () => {
    const s = await (await ownerFetch(`${base}/agents/provider?id=goose`)).json()
    expect(s).toMatchObject({
        id: 'goose', installed: true, version: '1.24.0', latest: null, newer: false, updating: false,
        config: join(dir, 'config/config.yaml'),
    })
    expect((await ownerFetch(`${base}/agents/provider?id=nope`)).status).toBe(404)
})

test('its config is made, saved over, and kept when it changed in between', async () => {
    const path = '/agents/provider/config'
    expect((await (await ownerFetch(`${base}${path}?id=goose`)).json()).text).toBeNull()
    expect(await (await ownerFetch(`${base}/agents/provider/schema?id=goose`)).json()).toEqual({ schema: null })
    expect((await post(path, { id: 'goose', text: 'a: 1\n', was: null })).status).toBe(200)
    expect((await post(path, { id: 'goose', text: 'a: 2\n', was: null })).status).toBe(409)
    expect((await post(path, { id: 'goose', text: 'a: [', was: 'a: 1\n' })).status).toBe(400)
    expect((await post(path, { id: 'goose', text: 'a: 3\n' })).status).toBe(400)
    expect(readFileSync(join(dir, 'config/config.yaml'), 'utf8')).toBe('a: 1\n')
})

test('open asks the window for a new terminal running it; app control alone cannot start one', async () => {
    const sent: { content?: string; start?: string }[] = []
    registerWindow('w1', frame => {
        const f = frame as { reqId: string; args: { content?: string; start?: string } }
        sent.push(f.args)
        queueMicrotask(() => resolveReply(f.reqId, { ok: true, result: {} }))
    })
    expect(await (await post('/agents/provider/open', { id: 'goose' })).json()).toMatchObject({ ok: true })
    expect(sent[0]).toMatchObject({ start: 'goose' })
    expect(sent[0]!.content).toStartWith('::term:')
    await post('/ui/command', { action: 'open-tab', args: { content: '::term:x', start: 'goose' } })
    expect(sent[1]!.content).toBe('::term:x')
    expect(sent[1]!.start).toBeUndefined()
})

test('an ai session reaches none of it', async () => {
    const agent = agentFetch as unknown as typeof ownerFetch
    for (const p of ['/agents/provider?id=goose', '/agents/provider/config?id=goose', '/agents/provider/schema?id=goose'])
        expect((await agent(base + p)).status).toBe(403)
    for (const p of ['update', 'config', 'open'])
        expect((await post(`/agents/provider/${p}`, { id: 'goose', text: '', was: null }, agent)).status).toBe(403)
})
