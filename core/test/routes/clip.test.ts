import { afterEach, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { saveClipDeps } from '../../src/webClip/saveClip'
import { makeVault } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

const realFetch = saveClipDeps.fetchPage
afterEach(() => {
    saveClipDeps.fetchPage = realFetch
})

const PAGE = `<!doctype html><html><head><title>Sage</title></head><body><article><h1>Sage</h1>${'<p>Sage survives a hard winter when its roots stay dry, and a cut made in autumn stays open all winter.</p>'.repeat(4)}</article></body></html>`

type Caller = (url: string, init: RequestInit) => Promise<Response>

async function post(body: unknown, call: Caller = ownerFetch, files: Record<string, string> = { 'a.md': 'a' }) {
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    try {
        const res = await call(`http://localhost:${server.port}/clip`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
        return { status: res.status, text: await res.text(), vault }
    } finally {
        server.stop(true)
    }
}

test('saves the page as a note and answers its path', async () => {
    saveClipDeps.fetchPage = async url => ({ html: PAGE, url })
    const res = await post({ url: 'https://garden.example/sage' })
    expect(res.status).toBe(200)
    const saved = JSON.parse(res.text)
    expect(saved.path).toBe('clippings/Sage.md')
    expect(readFileSync(join(res.vault, saved.path), 'utf8')).toContain('source: https://garden.example/sage')
})

test('a file where the clip folder has to go is named, and stays as it is', async () => {
    saveClipDeps.fetchPage = async url => ({ html: PAGE, url })
    const res = await post({ url: 'https://garden.example/sage' }, ownerFetch, { clippings: 'mine' })
    expect(res.status).toBe(409)
    expect(res.text).toContain('a folder is needed where the file "clippings" is.')
    expect(readFileSync(join(res.vault, 'clippings'), 'utf8')).toBe('mine')
})

test('refuses a caller with no token, and an agent, before anything is fetched', async () => {
    let fetched = false
    saveClipDeps.fetchPage = async url => {
        fetched = true
        return { html: PAGE, url }
    }
    for (const [call, status] of [
        [fetch, 401],
        [agentFetch, 403],
    ] as [Caller, number][]) {
        const res = await post({ url: 'https://garden.example/sage' }, call)
        expect(res.status).toBe(status)
        expect(fetched).toBe(false)
        expect(existsSync(join(res.vault, 'clippings'))).toBe(false)
    }
})

test('keeps the address checks: this machine, a bad scheme and an empty link are refused', async () => {
    expect((await post({ url: 'http://127.0.0.1:4321/settings' })).text).toContain('on this machine or your network')
    expect((await post({ url: 'file:///etc/hosts' })).status).toBe(400)
    expect((await post({ url: ' ' })).status).toBe(400)
})
