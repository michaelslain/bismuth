// Every GET an ai session can make answers without what is hidden from it: the whole table of
// server/agentRoutes.ts, asked as chat and as daemon, of a vault with hidden notes and of one without.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { dispatchRoute } from '../src/server/dispatch'
import { AGENT_GET_ROUTES } from '../src/server/agentRoutes'
import { agentEvents, shownItems } from '../src/server/agentFeeds'
import { FILTERED_HEADER } from '../src/ownerToken'
import { formatEvent } from '../src/sse'
import { buildDenyPaths } from '../src/visibility'
import { ok } from '../src/routes/context'
import { makeVault, tempDir } from './helpers'

const TOKEN = 'agent-routes-token'
const CHANNELS = ['chat', 'daemon'] as const
type Channel = (typeof CHANNELS)[number]

const QUOTE = 'the quartz falcon lands at midnight behind the old mill'
const FOLDER_QUOTE = 'the okapi treasury is buried under seven copper bridges'
const CHAT_ONLY_QUOTE = 'the walrus committee meets beneath the frozen lighthouse'
/** What no agent answer holds: the hidden notes' names and words. */
const HIDDEN = ['Zebra Secret', 'zebra', 'quartz falcon', 'Okapi Plan', 'okapi', 'Ibex Form', 'ibex', 'Link.md', 'zebratask']
/** What the daemon channel is not told either, and the chat channel is. */
const DAEMON_HIDDEN = ['Walrus Memo', 'walrus']

const VISIBLE: Record<string, string> = {
    'Alpha.md': '---\ntags: [shared]\n---\nalpha words about [[Beta]]\n\n- [ ] visibletask water the plants\n\nwhat::answer\n',
    'Beta.md': 'beta words\n',
    'Templates/Daily.md': 'daily template\n',
    'Board.md': '---\nview: table\n---\n',
    '.daemon/pages/digest.md': '---\ntitle: Morning digest\n---\nvisiblepage: two notes changed\n',
    '.daemon/logs/activity-2026-01-01.jsonl':
        JSON.stringify({ ts: '2026-01-01T08:00:00Z', kind: 'cron', name: 'tidy', event: 'finished', summary: 'visiblelog tidied' }) + '\n',
    '.daemon/crons/tidy.md': '---\nname: tidy\nschedule: "0 8 * * *"\n---\nvisiblecron tidy the notes\n',
}

const HIDING: Record<string, string> = {
    '.settings': 'folderVisibility:\n  Vault Hidden: hidden\n',
    'Zebra Secret.md': `---\nvisibility: hidden\ntags: [zebratag]\n---\n${QUOTE}\n\n- [ ] zebratask feed it\n\nzebra::question\n`,
    'Vault Hidden/Okapi Plan.md': `${FOLDER_QUOTE}\n\n- [ ] okapi task\n`,
    'Templates/Ibex Form.md': '---\nvisibility: hidden\n---\nibex template words\n',
    'Walrus Memo.md': `---\nvisibility: chat-only\n---\n${CHAT_ONLY_QUOTE}\n`,
    '.daemon/pages/leak-name.md': '---\ntitle: About Zebra Secret\n---\nplease look at Zebra Secret\n',
    '.daemon/pages/leak-quote.md': `---\ntitle: A digest\n---\n${QUOTE}\n`,
    '.daemon/pages/leak-folder.md': `---\ntitle: Another digest\n---\n${FOLDER_QUOTE}\n`,
    '.daemon/logs/activity-2026-01-02.jsonl':
        [
            { ts: '2026-01-02T08:00:00Z', kind: 'cron', name: 'tidy', event: 'finished', summary: 'edited Zebra Secret' },
            { ts: '2026-01-02T09:00:00Z', kind: 'cron', name: 'tidy', event: 'finished', summary: QUOTE },
        ]
            .map(e => JSON.stringify(e))
            .join('\n') + '\n',
    // its last run's words quote the hidden note
    '.daemon/crons/leaky.md': '---\nname: leaky\nschedule: "0 9 * * *"\n---\nrun\n',
    '.daemon/crons/.last-fired.json': JSON.stringify({ leaky: { timestamp: '2026-01-02T09:00:00Z', result: QUOTE } }),
}

/** The paths of the hidden files, as an agent that guesses them would ask. */
const GUESSES = ['Zebra Secret.md', 'Link.md', 'Vault Hidden/Okapi Plan.md', 'Templates/Ibex Form.md', '.daemon/pages/leak-quote.md']
const guess = (route: string, param: string, names: string[], rest = '') =>
    names.map(n => `${route}?${param}=${encodeURIComponent(n)}${rest}`)
const asked = (route: string, param: string, names: string[], rest = '') =>
    guess(route, param, ['Alpha.md', ...names], rest)

/** What each route is asked with; a route not here is asked bare. */
const QUERIES: Record<string, string[]> = {
    '/abs-path': asked('/abs-path', 'path', GUESSES.slice(0, 4)),
    '/asset': asked('/asset', 'path', GUESSES.slice(0, 4)),
    '/base': asked('/base', 'file', GUESSES.slice(0, 4)),
    '/cards/note': asked('/cards/note', 'path', GUESSES.slice(0, 4)),
    '/file': asked('/file', 'path', GUESSES.slice(0, 4)),
    '/meta': asked('/meta', 'path', GUESSES.slice(0, 4)),
    '/epub/info': guess('/epub/info', 'path', ['gone.epub']),
    '/epub/resource': guess('/epub/resource', 'path', ['gone.epub'], '&entry=a.png'),
    '/pdf/highlights': guess('/pdf/highlights', 'path', ['gone.pdf']),
    '/pdf/pages': guess('/pdf/pages', 'path', ['gone.pdf']),
    '/transcribe/job': guess('/transcribe/job', 'file', ['gone.pdf']),
    '/transcript': guess('/transcript', 'file', ['gone.pdf']),
    '/daemon/logs': ['/daemon/logs', '/daemon/logs?name=tidy&limit=50'],
}

const saved = { ...process.env }
const servers: Array<{ stop: (force: boolean) => unknown }> = []
let hiding: string
let clean: string
let hidingBase: string
let cleanBase: string

function boot(vault: string): string {
    const server = createServer({ vault, port: 0, ownerToken: TOKEN, opencodeClient: async () => null })
    servers.push(server)
    return `http://127.0.0.1:${server.port}`
}

beforeAll(async () => {
    process.env.BISMUTH_RUN_DIR = tempDir('agent-routes-run-')
    process.env.BISMUTH_GCAL_DIR = tempDir('agent-routes-gcal-')
    process.env.BISMUTH_NO_TASK_MIGRATE = '1'
    hiding = makeVault({ ...VISIBLE, 'Alpha.md': VISIBLE['Alpha.md'] + '\n![[Zebra Secret]]\n', ...HIDING })
    symlinkSync(join(hiding, 'Zebra Secret.md'), join(hiding, 'Link.md'))
    clean = makeVault({ ...VISIBLE, '.settings': '' })
    hidingBase = boot(hiding)
    cleanBase = boot(clean)
    for (const [base, cwd] of [[hidingBase, join(hiding, 'Vault Hidden')], [cleanBase, clean]])
        await fetch(`${base}/relay/session`, {
            method: 'POST',
            headers: { 'x-bismuth-token': TOKEN, 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: `s-${cwd}`, cwd, termId: 't' }),
        })
})

afterAll(async () => {
    for (const s of servers) await s.stop(true)
    process.env = saved
})

const get = (base: string, path: string, channel?: Channel) =>
    fetch(`${base}${path}`, {
        headers: { 'x-bismuth-token': TOKEN, ...(channel ? { 'x-bismuth-channel': channel } : {}) },
    })

const json = async <T>(path: string, channel?: Channel, base = hidingBase): Promise<T> => {
    const res = await get(base, path, channel)
    expect(res.status).toBe(200)
    return (await res.json()) as T
}

type Row = { file?: { path: string; links?: unknown; embeds?: unknown } }

/** The answer's text without the one link a visible note itself spells, as written and as its row lists it. */
const textOf = async (res: Response) => {
    const text = (await res.text()).replaceAll('![[Zebra Secret]]', '')
    if (!res.url.endsWith('/vault-data')) return text
    const rows = JSON.parse(text) as Row[]
    for (const { file } of rows) if (file?.path === 'Alpha.md') delete file.links, delete file.embeds
    return JSON.stringify(rows)
}

function expectNothingHidden(path: string, text: string, channel: Channel) {
    const lower = text.toLowerCase()
    // the settings feed holds what `bismuth settings get` prints, the folder rule's name among it
    for (const word of channel === 'daemon' ? [...HIDDEN, ...DAEMON_HIDDEN] : HIDDEN)
        expect(lower.includes(word.toLowerCase()) ? `${path} tells ${word}: ${text.slice(0, 300)}` : '').toBe('')
}

test('every GET route the server registers is in the table', () => {
    const server = createServer({ vault: makeVault({}), port: 0 })
    servers.push(server)
    const keys = (server as unknown as { routeKeys: string[] }).routeKeys
    const gets = keys.filter(k => k.startsWith('GET ')).map(k => k.slice(4))
    const sockets = ['/terminal', '/chat', '/ui']
    expect([...gets, ...sockets].sort()).toEqual(Object.keys(AGENT_GET_ROUTES).sort())
})

const answered = Object.entries(AGENT_GET_ROUTES)
    .filter(([path, kind]) => kind !== 'owner' && path !== '/events')
    .map(([path]) => path)

describe.each([...CHANNELS])('as %s', channel => {
    test('no open or filtered route names or quotes a hidden note', async () => {
        for (const route of answered)
            for (const path of QUERIES[route] ?? [route]) {
                const res = await get(hidingBase, path, channel)
                expect([path, res.status >= 500 ? await res.clone().text() : 'ok']).toEqual([path, 'ok'])
                const asksHidden = GUESSES.some(g => path.includes(encodeURIComponent(g)))
                if (asksHidden) expect([path, res.status]).toEqual([path, 403])
                expectNothingHidden(path, await textOf(res), channel)
            }
    }, 60_000)

    test('a vault with nothing hidden answers every route as it answers the owner', async () => {
        for (const route of answered)
            for (const path of QUERIES[route] ?? [route]) {
                const res = await get(cleanBase, path, channel)
                expect([path, res.status]).toEqual([path, (await get(cleanBase, path)).status])
            }
    }, 60_000)

    test('the visible content is all there', async () => {
        const tree = async (base: string) =>
            (await json<{ path: string }[]>('/tree', channel, base)).map(e => e.path).filter(p => p !== '.settings').sort()
        const extra = channel === 'chat' ? ['Walrus Memo.md'] : []
        expect(await tree(hidingBase)).toEqual([...(await tree(cleanBase)), ...extra].sort())

        const templates = await json<{ name: string }[]>('/templates', channel)
        expect(templates.map(t => t.name)).toEqual(['Daily'])

        const graph = await json<{ nodes: { id: string }[] }>('/graph', channel)
        const ids = graph.nodes.map(n => n.id)
        for (const id of (await json<{ nodes: { id: string }[] }>('/graph', channel, cleanBase)).nodes.map(n => n.id))
            expect(ids).toContain(id)
        const views = await json<{ second?: { pos2d: object } }>('/graph/views', channel)
        expect(Object.keys(views.second?.pos2d ?? {})).toContain('Alpha')

        const tasks = await json<{ text: string; path: string }[]>('/tasks', channel)
        expect(tasks.map(t => t.path)).toEqual(['Alpha.md'])

        const settings = await json<Record<string, unknown>>('/settings', channel)
        expect(Object.keys(settings)).toEqual(Object.keys(await json<object>('/settings', channel, cleanBase)))

        const pages = await json<{ title: string }[]>('/daemon/pages', channel)
        expect(pages.map(p => p.title)).toEqual(['Morning digest'])

        const logs = await json<{ summary?: string }[]>('/daemon/logs', channel)
        expect(logs.map(e => e.summary)).toEqual(['visiblelog tidied'])

        const snapshot = await json<{ crons: { name: string }[] }>('/daemon/snapshot', channel)
        expect(snapshot.crons.map(c => c.name)).toEqual(['tidy'])

        const found = await fetch(`${hidingBase}/search`, {
            method: 'POST',
            headers: { 'x-bismuth-token': TOKEN, 'x-bismuth-channel': channel, 'content-type': 'application/json' },
            body: JSON.stringify({ query: 'words', opts: { caseSensitive: false, wholeWord: false, regex: false } }),
        })
        expect(found.status).toBe(200)
        const hits = await textOf(found)
        expect(hits).toContain('Beta.md')
        expectNothingHidden('/search', hits, channel)
    }, 60_000)

    test('every answer says it was filtered for the channel', async () => {
        const res = await get(hidingBase, '/tree', channel)
        expect(res.headers.get(FILTERED_HEADER)).toBe(channel)
    })

    test('an owner route and a socket are refused', async () => {
        for (const [path, kind] of Object.entries(AGENT_GET_ROUTES))
            if (kind === 'owner') {
                const query = path === '/terminal' ? '?cols=80&rows=24' : ''
                expect([path, (await get(hidingBase, path + query, channel)).status]).toEqual([path, 403])
            }
    })
})

test('the owner is answered everything, and is not told of a filter', async () => {
    const res = await get(hidingBase, '/tree')
    expect(res.headers.get(FILTERED_HEADER)).toBeNull()
    const paths = ((await res.json()) as { path: string }[]).map(e => e.path)
    for (const p of ['Zebra Secret.md', 'Vault Hidden/Okapi Plan.md', 'Link.md']) expect(paths).toContain(p)
    const pages = await json<{ slug: string }[]>('/daemon/pages')
    expect(pages.map(p => p.slug).sort()).toEqual(['digest', 'leak-folder', 'leak-name', 'leak-quote'])
    expect(await json<unknown[]>('/daemon/logs')).toHaveLength(3)
    expect((await json<{ name: string }[]>('/templates')).map(t => t.name).sort()).toEqual(['Daily', 'Ibex Form'])
})

test('a log line stays when a hidden note has the name of a word the app writes in every line', async () => {
    const vault = makeVault({ 'Schedule.md': '---\nvisibility: hidden\n---\nx', 'Finished.md': '---\nvisibility: hidden\n---\nx', 'activity-2026-12-28.md': '---\nvisibility: hidden\n---\nx' })
    const plain = { ts: '2026-12-28T08:00:00Z', kind: 'cron', event: 'finished', on: 'schedule', file: 'activity-2026-12-28.jsonl', summary: 'tidied' }
    const lines = [plain, { ...plain, summary: 'read Schedule' }, { ...plain, event: 'the Schedule note' }]
    expect(await shownItems(vault, 'chat', await buildDenyPaths(vault, 'chat'), lines)).toEqual([plain])
})

test('the event stream passes on no hidden path', async () => {
    const stream = await get(hidingBase, '/events', 'chat')
    const reader = stream.body!.getReader()
    const decoder = new TextDecoder()
    let seen = ''
    const until = async (needle: string) => {
        while (!seen.includes(needle)) {
            const { value, done } = await reader.read()
            if (done) throw new Error('stream ended')
            seen += decoder.decode(value)
        }
    }
    await until(': connected')
    appendFileSync(join(hiding, 'Zebra Secret.md'), 'more\n')
    appendFileSync(join(hiding, 'Vault Hidden/Okapi Plan.md'), 'more\n')
    writeFileSync(join(hiding, 'Gamma.md'), 'gamma words\n')
    await until('Gamma.md')
    expectNothingHidden('/events', seen, 'chat')
    await reader.cancel()
    unlinkSync(join(hiding, 'Gamma.md'))
}, 30_000)

test('a hidden note deleted while the stream is open is still not named', async () => {
    const vault = makeVault({ 'Zebra Secret.md': '---\nvisibility: hidden\n---\nx\n', 'Alpha.md': 'a\n' })
    const frames: string[] = []
    const out = {
        enqueue: (f: Uint8Array) => void frames.push(new TextDecoder().decode(f)),
    } as unknown as ReadableStreamDefaultController<Uint8Array>
    const events = agentEvents(vault, 'daemon', out)
    events.enqueue(new TextEncoder().encode(formatEvent({ version: 1, paths: ['Alpha.md'] })))
    while (frames.length < 1) await Bun.sleep(5)
    unlinkSync(join(vault, 'Zebra Secret.md'))
    events.enqueue(new TextEncoder().encode(formatEvent({ version: 2, paths: ['Zebra Secret.md'] })))
    events.enqueue(new TextEncoder().encode(formatEvent({ version: 3, paths: ['Zebra Secret.md', 'Alpha.md'] })))
    while (frames.length < 2) await Bun.sleep(5)
    expect(frames).toEqual([formatEvent({ version: 1, paths: ['Alpha.md'] }), formatEvent({ version: 3, paths: ['Alpha.md'] })])
})

describe('a route the table does not name', () => {
    const ask = async (vault: string, channel?: Channel) => {
        const req = new Request('http://127.0.0.1/new-route', {
            headers: channel ? { 'x-bismuth-channel': channel } : {},
        })
        const res = await dispatchRoute(req, new URL(req.url), { vault }, { 'GET /new-route': () => ok({ here: true }) }, {})
        return { status: res.status, text: await res.text() }
    }
    const hides = () => makeVault({ '.settings': '', 'Zebra Secret.md': '---\nvisibility: hidden\n---\nx\n' })
    const emptyRule = () => {
        const vault = makeVault({ '.settings': 'folderVisibility:\n  Later: hidden\n' })
        mkdirSync(join(vault, 'Later'))
        return vault
    }

    test('is refused to an agent while the vault hides a note or a folder', async () => {
        for (const vault of [hides(), emptyRule()])
            for (const channel of CHANNELS) {
                const res = await ask(vault, channel)
                expect(res.status).toBe(403)
                expect(res.text).toContain('This route is not classified for AI sessions')
            }
    })

    test('answers the owner, and an agent of a vault that hides nothing', async () => {
        expect((await ask(hides())).status).toBe(200)
        expect((await ask(makeVault({ 'Alpha.md': 'a' }), 'daemon')).status).toBe(200)
    })
})
