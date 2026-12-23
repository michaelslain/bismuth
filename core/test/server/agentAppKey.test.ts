// The agent app key (ownerToken.ts's agentAppKey): what a chat's sandboxed shell presents. It opens
// the app-control routes and blended search, as the chat channel, and nothing else; a hidden file stays
// out of what the app's windows and search report to it and cannot be opened through it.
import { test, expect, afterAll, beforeAll } from 'bun:test'
import { createServer } from '../../src/server'
import { AGENT_KEY_HEADER, agentAppKey, agentAskKey } from '../../src/ownerToken'
import { agentAppAccess, agentAskAccess } from '../../src/agentAppAccess'
import { buildChatSandboxOption } from '../../src/chat/spawn'
import { resetUiControl } from '../../src/uiControl'
import { makeVault } from '../helpers'
import { ownerFetch, ownerSocketUrl, ownerTokenForPort } from '../support/ownerFetch'

const vault = makeVault({
    'open.md': '# Open\n',
    'secret.md': '---\nvisibility: hidden\n---\n# Secret\n',
})
const server = createServer({ vault, port: 0 })
const base = `http://localhost:${server.port}`
const key = agentAppKey(ownerTokenForPort(server.port!))
const agent = (method: string, path: string, body?: unknown, k = key) =>
    fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', [AGENT_KEY_HEADER]: k },
        body: body === undefined ? undefined : JSON.stringify(body),
    })

/** The open tabs the fake window reports, and the commands it received. */
const snapshot = {
    activeTabId: 't2',
    tabs: [
        {
            tabId: 't1',
            label: 'open',
            active: false,
            leaves: [{ leafId: 'l1', content: 'open.md', label: 'open', active: true }],
        },
        {
            tabId: 't2',
            label: 'secret',
            active: true,
            leaves: [{ leafId: 'l2', content: 'secret.md', label: 'secret', active: true }],
        },
    ],
}
const received: { action: string; args: unknown }[] = []
let ws: WebSocket

beforeAll(async () => {
    resetUiControl()
    ws = new WebSocket(ownerSocketUrl(`ws://localhost:${server.port}/ui?w=w1`))
    await new Promise<void>((res, rej) => {
        ws.onopen = () => res()
        ws.onerror = () => rej(new Error('ws error'))
    })
    ws.onmessage = e => {
        const msg = JSON.parse(e.data as string)
        if (msg.type !== 'command') return
        received.push({ action: msg.action, args: msg.args })
        const result =
            msg.action === 'list-tabs'
                ? snapshot
                : msg.action === 'zoom-pane'
                  ? { path: 'secret.md', kind: 'pdf', page: 1, pageCount: 1, zoom: 1, mode: 'scroll' }
                  : { opened: msg.args?.content }
        ws.send(JSON.stringify({ type: 'reply', reqId: msg.reqId, ok: true, result }))
    }
    ws.send(JSON.stringify({ type: 'tabs', snapshot }))
    for (let i = 0; i < 100; i++) {
        const w = (await (await ownerFetch(`${base}/ui/windows`)).json()) as unknown[]
        if (w.length === 1) break
        await Bun.sleep(20)
    }
})
afterAll(() => {
    ws?.close()
    server.stop(true)
})

test('the key opens the app-control routes, and only those', async () => {
    expect((await agent('GET', '/ui/windows')).status).toBe(200)
    expect((await agent('GET', '/vault-data')).status).toBe(401)
    expect((await agent('GET', '/notes')).status).toBe(401)
    expect((await agent('POST', '/vault/file', { path: 'x.md', content: '' })).status).toBe(401)
    expect((await agent('GET', '/ui/windows', undefined, 'wrong')).status).toBe(401)
    // The owner token, sent as the agent key, opens nothing either.
    expect((await agent('GET', '/vault-data', undefined, ownerTokenForPort(server.port!))).status).toBe(401)
})

test('the ask key opens asking, and nothing else', async () => {
    const ask = agentAskKey(ownerTokenForPort(server.port!))
    expect(agentAskAccess(vault)).toEqual({ api: base, key: ask, port: server.port! })
    expect(agentAskAccess('/nowhere')).toBeUndefined()
    for (const k of [ask, key]) {
        expect((await agent('POST', '/ask', {}, k)).status).toBe(400)
        expect((await agent('POST', '/find-ai', {}, k)).status).toBe(400)
        expect((await agent('POST', '/ask', { question: 'x', vault: '/some/other/vault' }, k)).status).toBe(409)
        // a hidden note and a missing one read the same
        const find = async (path: string) => {
            const r = await agent('POST', '/find-ai', { path, query: 'x', text: 'x' }, k)
            return [r.status, (await r.text()).replace(path, 'P')]
        }
        expect(await find('secret.md')).toEqual(await find('nope.md'))
        expect((await find('secret.md'))[0]).toBe(404)
    }
    expect((await agent('POST', '/ask', {}, 'wrong')).status).toBe(401)
    for (const [m, p] of [['GET', '/ui/windows'], ['POST', '/ui/command'], ['POST', '/render/pdf'], ['POST', '/search/hybrid'], ['GET', '/vault-data'], ['GET', '/ask']] as const)
        expect([p, (await agent(m, p, m === 'POST' ? {} : undefined, ask)).status]).toEqual([p, 401])
})

test('blended search through the key leaves out a hidden note, whatever channel the body names', async () => {
    for (const body of [{ query: 'Secret' }, { query: 'Secret', agent: 'daemon', channel: 'daemon' }]) {
        const res = await agent('POST', '/search/hybrid', body)
        expect(res.status).toBe(200)
        expect(JSON.stringify(await res.json())).not.toContain('secret.md')
    }
    const open = (await (await agent('POST', '/search/hybrid', { query: 'Open' })).json()) as {
        hits: { path: string }[]
    }
    expect(open.hits.map(h => h.path)).toContain('open.md')
    expect((await agent('POST', '/search/hybrid', { query: 'Open', vault: `${vault}/` })).status).toBe(200)
    expect((await agent('POST', '/search/hybrid', { query: 'Open', vault: '/some/other/vault' })).status).toBe(409)
    const owner = (await (
        await ownerFetch(`${base}/search/hybrid`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: 'Secret' }),
        })
    ).json()) as { hits: { path: string }[] }
    expect(owner.hits.map(h => h.path)).toContain('secret.md')
})

test('a window seen through the key is labelled by its id alone', async () => {
    const windows = (await (await agent('GET', '/ui/windows')).json()) as { label: string }[]
    expect(windows).toEqual([expect.objectContaining({ id: 'w1', label: 'w1' })])
    const owner = (await (await ownerFetch(`${base}/ui/windows`)).json()) as { label: string }[]
    expect(owner[0]!.label).toContain('secret')
})

test('list-tabs drops a hidden pane for the key, not for the owner', async () => {
    const seen = (await (await agent('POST', '/ui/command', { action: 'list-tabs' })).json()) as {
        result: unknown
    }
    expect(seen.result).toEqual({ activeTabId: null, tabs: [snapshot.tabs[0]] })
    expect(JSON.stringify(seen)).not.toContain('secret')
    const owner = (await (
        await ownerFetch(`${base}/ui/command`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'list-tabs' }),
        })
    ).json()) as { result: typeof snapshot }
    expect(owner.result).toEqual(snapshot)
})

test('a hidden file answers as a missing one and never reaches the window', async () => {
    const before = received.length
    const open = await agent('POST', '/ui/command', { action: 'open-tab', args: { content: 'open.md' } })
    expect(open.status).toBe(200)
    const hidden = await agent('POST', '/ui/command', { action: 'open-tab', args: { content: 'secret.md' } })
    const missing = await agent('POST', '/ui/command', { action: 'open-tab', args: { content: 'nope.md' } })
    expect(hidden.status).toBe(404)
    expect(missing.status).toBe(404)
    expect((await hidden.text()).replace('secret', 'X')).toBe((await missing.text()).replace('nope', 'X'))
    const split = await agent('POST', '/ui/command', {
        action: 'split-pane',
        args: { content: 'secret', side: 'right' },
    })
    expect(split.status).toBe(404)
    // A page that shows one file (export options) is the file, for the key.
    const exportHidden = await agent('POST', '/ui/command', { action: 'open-tab', args: { content: '::export:secret.md' } })
    const annotateHidden = await agent('POST', '/ui/command', { action: 'open-tab', args: { content: '::annotate:secret.md' } })
    expect(exportHidden.status).toBe(404)
    expect(annotateHidden.status).toBe(404)
    expect(received.slice(before).map(r => r.action)).toEqual(['open-tab'])
})

test('a pane showing a hidden file through a page is dropped for the key', async () => {
    snapshot.tabs.push({
        tabId: 't3',
        label: 'export secret',
        active: false,
        leaves: [{ leafId: 'l3', content: '::export:secret.md', label: 'export secret', active: true }],
    })
    try {
        const seen = (await (await agent('POST', '/ui/command', { action: 'list-tabs' })).json()) as {
            result: { tabs: { tabId: string }[] }
        }
        expect(seen.result.tabs.map(t => t.tabId)).toEqual(['t1'])
    } finally {
        snapshot.tabs.pop()
    }
})

test('a reply naming a hidden file reads as no such pane', async () => {
    const zoom = (await (
        await agent('POST', '/ui/command', { action: 'zoom-pane', args: {} })
    ).json()) as { ok: boolean; error?: string }
    expect(zoom).toEqual({ ok: false, error: 'no such pane is open' })
})

test('a move naming a hidden file is refused for the key', async () => {
    const res = await agent('POST', '/ui/command', {
        action: 'path-moved',
        args: { from: 'secret.md', to: 'other.md' },
    })
    expect(res.status).toBe(400)
})

test('a sandboxed chat is handed the app port and the key', () => {
    const access = agentAppAccess(vault)
    expect(access).toEqual({
        env: { BISMUTH_API: base, BISMUTH_AGENT_KEY: key },
        allowedDomains: [`localhost:${server.port}`],
    })
    const deny = [{ rel: 'secret.md', abs: `${vault}/secret.md` }]
    const sandbox = buildChatSandboxOption(deny, vault, access) as { network?: unknown }
    expect(sandbox.network).toEqual({ allowedDomains: [`localhost:${server.port}`] })
    expect(agentAppAccess(`${vault}/`)).toEqual(access)
    expect(agentAppAccess('/nowhere')).toBeUndefined()
})
