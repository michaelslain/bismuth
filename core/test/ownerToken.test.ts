import { afterAll, test, expect } from 'bun:test'
import { isPattern, patternSource } from './support/agentRules'
import {
    existsSync,
    readFileSync,
    writeFileSync,
    symlinkSync,
    realpathSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { createServer } from '../src/server'
import { stopAllOpencodeServers } from '../src/chatProviders/opencode/opencodeServer'
import {
    mintOwnerToken,
    resolveRequestChannel,
    ownerTokenDenyPath,
    ownerTokenDenyPaths,
} from '../src/ownerToken'
import { readRunRecords, runRecordPath } from '../src/runRegistry'
import { buildDenyPaths } from '../src/visibility'
import { buildChatSandboxOption } from '../src/chat'
import { makeVault, makeSampleVault, tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

// Isolate the run registry for this whole file: writeRunRecord/readRunRecords must never touch
// the real ~/.bismuth/run while these tests boot throwaway servers (mirrors the module-scope
// BISMUTH_DAEMON_DIR isolation at the top of server.test.ts).
process.env.BISMUTH_RUN_DIR = tempDir('bismuth-ownertoken-run-')

// A route here that asks opencode something starts a real `opencode serve`: it runs on a throwaway home
// (never the user's own opencode config, auth or database) and is stopped when the file ends.
const HOME_ENV = ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME'] as const
const savedHomeEnv = Object.fromEntries(HOME_ENV.map(k => [k, process.env[k]]))
const tempHome = tempDir('bismuth-ownertoken-home-')
process.env.HOME = tempHome
for (const k of HOME_ENV.slice(1)) process.env[k] = join(tempHome, k.toLowerCase())

afterAll(() => {
    stopAllOpencodeServers()
    for (const k of HOME_ENV) {
        if (savedHomeEnv[k] === undefined) delete process.env[k]
        else process.env[k] = savedHomeEnv[k]
    }
})

/** This boot's owner token, read back off the run record `createServer` just wrote (synchronous
 *  — writeRunRecord runs before createServer returns, so no race/poll is needed). */
function tokenFor(vault: string): string {
    const rec = readRunRecords().find(r => r.vault === vault)
    if (!rec?.token) throw new Error(`no run record/token found for ${vault}`)
    return rec.token
}

/** A request the way the caller named in its headers makes it: the owner when it presents a token
 *  itself, otherwise an agent on the daemon channel (the tokenless posture). */
const call = (url: string, init?: RequestInit) =>
    new Headers(init?.headers).has('x-bismuth-token')
        ? ownerFetch(url, init)
        : agentFetch(url, init)

// ---- resolveRequestChannel — PURE, table-driven -----------------------------------------------

test('resolveRequestChannel: a matching X-Bismuth-Token is the owner, unconditionally', () => {
    const headers = new Headers({ 'X-Bismuth-Token': 'secret123' })
    expect(resolveRequestChannel(headers, 'secret123')).toBe('owner')
})

test('resolveRequestChannel: a valid token with X-Bismuth-Channel: chat lowers itself to chat', () => {
    const headers = new Headers({
        'X-Bismuth-Token': 'secret123',
        'X-Bismuth-Channel': 'chat',
    })
    expect(resolveRequestChannel(headers, 'secret123')).toBe('chat')
})

test('resolveRequestChannel: a valid token with X-Bismuth-Channel: daemon lowers itself to daemon', () => {
    const headers = new Headers({
        'X-Bismuth-Token': 'secret123',
        'X-Bismuth-Channel': 'daemon',
    })
    expect(resolveRequestChannel(headers, 'secret123')).toBe('daemon')
})

test('resolveRequestChannel: a valid token with an unrecognized channel stays the owner', () => {
    const headers = new Headers({
        'X-Bismuth-Token': 'secret123',
        'X-Bismuth-Channel': 'owner',
    })
    expect(resolveRequestChannel(headers, 'secret123')).toBe('owner')
})

test('resolveRequestChannel: a wrong token with chat is chat, with nothing else is daemon', () => {
    expect(
        resolveRequestChannel(
            new Headers({
                'X-Bismuth-Token': 'nope',
                'X-Bismuth-Channel': 'chat',
            }),
            'secret123',
        ),
    ).toBe('chat')
    expect(
        resolveRequestChannel(
            new Headers({ 'X-Bismuth-Token': 'nope' }),
            'secret123',
        ),
    ).toBe('daemon')
})

test('resolveRequestChannel: a mismatched token falls through to the channel header', () => {
    const headers = new Headers({
        'X-Bismuth-Token': 'wrong-token',
        'X-Bismuth-Channel': 'chat',
    })
    expect(resolveRequestChannel(headers, 'secret123')).toBe('chat')
})

test('resolveRequestChannel: no headers at all defaults to daemon — the stricter tier', () => {
    expect(resolveRequestChannel(new Headers(), 'secret123')).toBe('daemon')
})

test('resolveRequestChannel: X-Bismuth-Channel: chat is honored without a token', () => {
    const headers = new Headers({ 'X-Bismuth-Channel': 'chat' })
    expect(resolveRequestChannel(headers, 'secret123')).toBe('chat')
})

test('resolveRequestChannel: an unrecognized channel value defaults to daemon, never chat', () => {
    const headers = new Headers({ 'X-Bismuth-Channel': 'bogus-value' })
    expect(resolveRequestChannel(headers, 'secret123')).toBe('daemon')
})

test('resolveRequestChannel: an empty server token can never match — fails closed, not open', () => {
    // A misconfigured boot (should never happen — server.ts always mints one via mintOwnerToken)
    // must still fail CLOSED: an empty token is falsy, so it can never grant "owner", not even to
    // an equally-empty presented header.
    const headers = new Headers({ 'X-Bismuth-Token': '' })
    expect(resolveRequestChannel(headers, '')).toBe('daemon')
})

test('mintOwnerToken: a long random hex string, different every call', () => {
    const a = mintOwnerToken()
    const b = mintOwnerToken()
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toBe(b)
})

test("ownerTokenDenyPath names the folder of every vault's run record, which each channel's deny plan must cover", () => {
    for (const vault of ['/tmp/some-vault-path', '/tmp/another'])
        expect(ownerTokenDenyPath()).toBe(dirname(runRecordPath(vault)))
})

// ---- CORS preflight: the browser must be ALLOWED TO SEND X-Bismuth-Token in the first place ----
//
// Every test below this point drives the server with Bun's `fetch`, which never enforces CORS —
// it will happily deliver a header the browser would have refused to send. That is exactly why a
// prior version of this file could pass in full while every real browser request carrying
// X-Bismuth-Token was silently blocked at the preflight: nothing here ever asked the server what
// its PREFLIGHT response actually promises. A browser decides whether to send the real request at
// all by parsing the OPTIONS response's Access-Control-Allow-Headers — so that is the exact value
// this test pins, independent of whether the follow-up request would have been accepted.
test('OPTIONS preflight for X-Bismuth-Token: Access-Control-Allow-Headers must name it, or the browser refuses to ever send the real request', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // a browser preflight carries no credential; the gate exempts OPTIONS
        const res = await fetch(`${base}/file?path=whatever.md`, {
            method: 'OPTIONS',
            headers: {
                Origin: 'http://localhost:1420',
                'Access-Control-Request-Method': 'GET',
                'Access-Control-Request-Headers': 'X-Bismuth-Token',
            },
        })
        const allowed = (res.headers.get('Access-Control-Allow-Headers') ?? '')
            .split(',')
            .map(h => h.trim().toLowerCase())
        expect(allowed).toContain('x-bismuth-token')
        expect(allowed).toContain('range')
        expect(allowed).toContain('if-none-match')
    } finally {
        server.stop(true)
    }
})

const WIN_ALIASES = [
    'secret.md::$DATA',
    'secret.md.',
    'secret.md ',
    'SECRET.MD',
    'Hidden/../secret.md::$DATA',
    'C:secret.md',
]

test.skipIf(process.platform !== 'win32')('GET /file and /meta refuse every Windows alias of a hidden note to an agent', async () => {
    const vault = makeVault({ 'secret.md': '---\nvisibility: hidden\n---\nWINALIAS-SECRET\n' })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        for (const route of ['file', 'meta'])
            for (const alias of WIN_ALIASES) {
                const res = await agentFetch(`${base}/${route}?path=${encodeURIComponent(alias)}`)
                expect(res.status, `${route} ${alias}`).toBe(403)
                expect(await res.text()).not.toContain('WINALIAS-SECRET')
            }
    } finally {
        server.stop(true)
    }
})

test.skipIf(process.platform === 'win32')('off Windows a colon or trailing dot is a file-name character: the aliases above name other files, not the hidden note', async () => {
    const vault = makeVault({ 'secret.md': '---\nvisibility: hidden\n---\nWINALIAS-SECRET\n' })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        for (const alias of ['secret.md::$DATA', 'secret.md.']) {
            const res = await agentFetch(`${base}/file?path=${encodeURIComponent(alias)}`)
            expect(await res.text()).not.toContain('WINALIAS-SECRET')
        }
        expect((await agentFetch(`${base}/file?path=secret.md`)).status).toBe(403)
    } finally {
        server.stop(true)
    }
})

// ---- HTTP routes: the tokenless request is refused/filtered, the tokenful one is not ----------

test('T-H1: GET /file — a hidden note 403s without the token and never leaks its body; 200 with the token; a visible note stays 200 either way', async () => {
    const vault = makeVault({
        'secret.md':
            '---\nvisibility: hidden\n---\nTOKEN-OWNERTOKEN-SECRET-1\n',
        'public.md': '# Public\nnothing sensitive here\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)

        const noTokenHidden = await call(`${base}/file?path=secret.md`)
        expect(noTokenHidden.status).toBe(403)
        expect(await noTokenHidden.text()).not.toContain(
            'TOKEN-OWNERTOKEN-SECRET-1',
        )

        const withTokenHidden = await ownerFetch(`${base}/file?path=secret.md`, {
            headers: { 'X-Bismuth-Token': token },
        })
        expect(withTokenHidden.status).toBe(200)
        expect(await withTokenHidden.text()).toContain(
            'TOKEN-OWNERTOKEN-SECRET-1',
        )

        const noTokenPublic = await call(`${base}/file?path=public.md`)
        expect(noTokenPublic.status).toBe(200)
        expect(await noTokenPublic.text()).toContain('Public')
    } finally {
        server.stop(true)
    }
})

test("T-H2: POST /search omits a hidden note's hits without the token, includes them with it", async () => {
    const vault = makeVault({
        'secret.md':
            '---\nvisibility: hidden\n---\nTOKEN-SEARCH-ONLY-IN-HIDDEN\n',
        'public.md': 'nothing interesting in here\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const search = async (
        headers?: Record<string, string>,
    ): Promise<Array<{ path: string }>> =>
        (await call(`${base}/search`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({
                query: 'TOKEN-SEARCH-ONLY-IN-HIDDEN',
                opts: { caseSensitive: false, wholeWord: false, regex: false },
            }),
        }).then(r => r.json())) as Array<{ path: string }>
    try {
        const token = tokenFor(vault)
        expect(await search()).toEqual([])
        const withToken = await search({ 'X-Bismuth-Token': token })
        expect(withToken.map(r => r.path)).toEqual(['secret.md'])
    } finally {
        server.stop(true)
    }
})

test("T-H3: POST /rows omits a hidden note's row without the token, includes it with it", async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\ntags: [x]\n---\n',
        'public.md': '---\ntags: [x]\n---\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const rows = async (
        headers?: Record<string, string>,
    ): Promise<Array<{ file: { path: string } }>> =>
        (await call(`${base}/rows`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({ spec: { kind: 'notes' } }),
        }).then(r => r.json())) as Array<{ file: { path: string } }>
    try {
        const token = tokenFor(vault)
        const noToken = await rows()
        expect(noToken.map(r => r.file.path).sort()).toEqual(['public.md'])
        const withToken = await rows({ 'X-Bismuth-Token': token })
        expect(withToken.map(r => r.file.path).sort()).toEqual([
            'public.md',
            'secret.md',
        ])
    } finally {
        server.stop(true)
    }
})

test("GET /vault-data mirrors POST /rows' filtering (same underlying feed)", async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\n---\n',
        'public.md': '',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)
        const noToken = (await (
            await call(`${base}/vault-data`)
        ).json()) as Array<{ file: { path: string } }>
        expect(noToken.map(r => r.file.path)).toEqual(['public.md'])
        const withToken = (await (
            await ownerFetch(`${base}/vault-data`, {
                headers: { 'X-Bismuth-Token': token },
            })
        ).json()) as Array<{ file: { path: string } }>
        expect(withToken.map(r => r.file.path).sort()).toEqual([
            'public.md',
            'secret.md',
        ])
    } finally {
        server.stop(true)
    }
})

test('POST /rows and GET /vault-data: nothing hidden shapes what an agent is answered', async () => {
    const vault = makeVault({
        'secret plan.md': '---\nvisibility: hidden\n---\n[[open]]',
        'open.md': '[[friend]]',
        'friend.md': '[[open]]',
        'picked.md': '---\nvisibility: hidden\ntype: base\nsource: notes\nwhere: file.name == "friend"\n---\n',
        'outer.md': '---\ntype: base\nsource: base\nref: "[[picked]]"\n---\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    type Answer = { file: { path: string; backlinks?: string[] } }[]
    const rows = async (spec: unknown, headers?: Record<string, string>): Promise<Answer> =>
        (await call(`${base}/rows`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({ spec }),
        }).then(r => r.json())) as Answer
    const paths = (a: Answer) => a.map(r => r.file.path).sort()
    const linking = (a: Answer) => a.find(r => r.file.path === 'open.md')?.file.backlinks
    try {
        const owner = { 'X-Bismuth-Token': tokenFor(vault) }
        for (const kind of ['notes', 'files']) {
            expect(linking(await rows({ kind }))).toEqual(['friend'])
            // after the agent's answer, so a cached row it was cut from would show
            expect(linking(await rows({ kind }, owner))).toEqual(['friend', 'secret plan'])
        }
        const named = 'file.backlinks.contains("secret plan")'
        expect(paths(await rows({ kind: 'notes', where: named }))).toEqual([])
        expect(paths(await rows({ kind: 'notes', where: named }, owner))).toEqual(['open.md'])
        for (const ref of ['[[picked]]', '[[outer]]']) {
            expect(paths(await rows({ kind: 'base', ref }))).toEqual([])
            expect(paths(await rows({ kind: 'base', ref }, owner))).toEqual(['friend.md'])
        }
        const data = async (headers?: Record<string, string>) =>
            (await (await call(`${base}/vault-data`, { headers })).json()) as Answer
        expect(linking(await data())).toEqual(['friend'])
        expect(linking(await data(owner))).toEqual(['friend', 'secret plan'])
    } finally {
        server.stop(true)
    }
})

test("GET /graph drops a hidden note's node (and every edge touching it) without the token", async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\n---\nlinks to [[public]]\n',
        'public.md': '# Public\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)
        const noToken = (await (await call(`${base}/graph`)).json()) as {
            nodes: Array<{ id: string }>
            edges: Array<{ from: string; to: string }>
        }
        const noTokenIds = noToken.nodes.map(n => n.id)
        expect(noTokenIds).not.toContain('secret')
        expect(noTokenIds).toContain('public')
        expect(
            noToken.edges.some(e => e.from === 'secret' || e.to === 'secret'),
        ).toBe(false)

        const withToken = (await (
            await ownerFetch(`${base}/graph`, {
                headers: { 'X-Bismuth-Token': token },
            })
        ).json()) as { nodes: Array<{ id: string }> }
        expect(withToken.nodes.map(n => n.id)).toContain('secret')
    } finally {
        server.stop(true)
    }
})

test("GET /graph carries no hidden note's title in any community label, for a tokenless caller", async () => {
    // >= 30 notes so communities are stamped at all, with the hidden note the one every note of its
    // cluster links to: the name that cluster takes (clusterNames.ts).
    const HIDDEN_TITLE = 'Quarterly Layoff Plan'
    const files: Record<string, string> = {}
    const spokes = Array.from({ length: 12 }, (_, i) => `spoke${i}`)
    files[`${HIDDEN_TITLE}.md`] = `---\nvisibility: hidden\n---\n# plan\n`
    for (const s of spokes) files[`${s}.md`] = `# ${s}\n[[${HIDDEN_TITLE}]]\n`
    for (const prefix of ['b', 'c']) {
        for (let i = 0; i < 12; i++)
            files[`${prefix}${i}.md`] =
                `[[${prefix}${(i + 1) % 12}]] [[${prefix}${(i + 2) % 12}]]\n`
    }
    const vault = makeVault(files)
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    type Labelled = {
        nodes: Array<{
            communityLabel?: string
            communityPathLabels?: string[]
        }>
    }
    const labels = (g: Labelled) =>
        g.nodes.flatMap(n => [n.communityLabel, ...(n.communityPathLabels ?? [])])
    try {
        const token = tokenFor(vault)
        const owner = (await (
            await ownerFetch(`${base}/graph`, {
                headers: { 'X-Bismuth-Token': token },
            })
        ).json()) as Labelled
        // Sanity: the owner's graph DOES label a community with the hidden title, so the next
        // assertion can fail.
        expect(labels(owner)).toContain(HIDDEN_TITLE)

        const daemon = (await (await call(`${base}/graph`)).json()) as Labelled
        expect(daemon.nodes.length).toBeGreaterThan(0)
        for (const l of labels(daemon))
            expect(l ?? '').not.toContain(HIDDEN_TITLE)
    } finally {
        server.stop(true)
    }
})

test("GET /tasks omits a hidden note's task line without the token", async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\n---\n- [ ] secret todo\n',
        'public.md': '- [ ] public todo\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)
        const noToken = (await (await call(`${base}/tasks`)).json()) as Array<{
            path: string
        }>
        expect(noToken.map(t => t.path)).toEqual(['public.md'])
        const withToken = (await (
            await ownerFetch(`${base}/tasks`, {
                headers: { 'X-Bismuth-Token': token },
            })
        ).json()) as Array<{ path: string }>
        expect(withToken.map(t => t.path).sort()).toEqual([
            'public.md',
            'secret.md',
        ])
    } finally {
        server.stop(true)
    }
})

test('GET /base and GET /meta 403 a hidden note without the token, 200 with it', async () => {
    const vault = makeVault({
        'secret.md': '---\nvisibility: hidden\nstatus: classified\n---\nbody\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)
        expect((await call(`${base}/base?file=secret.md`)).status).toBe(403)
        expect(
            (
                await ownerFetch(`${base}/base?file=secret.md`, {
                    headers: { 'X-Bismuth-Token': token },
                })
            ).status,
        ).toBe(200)

        expect((await call(`${base}/meta?path=secret.md`)).status).toBe(403)
        const withToken = await ownerFetch(`${base}/meta?path=secret.md`, {
            headers: { 'X-Bismuth-Token': token },
        })
        expect(withToken.status).toBe(200)
        expect(await withToken.json()).toMatchObject({ status: 'classified' })
    } finally {
        server.stop(true)
    }
})

test('GET /abs-path 403s a hidden note without the token, 200 with it', async () => {
    const vault = makeVault({ 'secret.md': '---\nvisibility: hidden\n---\n' })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)
        expect((await call(`${base}/abs-path?path=secret.md`)).status).toBe(
            403,
        )
        expect(
            (
                await ownerFetch(`${base}/abs-path?path=secret.md`, {
                    headers: { 'X-Bismuth-Token': token },
                })
            ).status,
        ).toBe(200)
    } finally {
        server.stop(true)
    }
})

test('GET /cards/note 403s a hidden note without the token, 200 with it', async () => {
    const vault = makeVault({
        'secret.md':
            '---\nvisibility: hidden\n---\n?- what is the secret\n?- the secret\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)
        expect((await call(`${base}/cards/note?path=secret.md`)).status).toBe(
            403,
        )
        expect(
            (
                await ownerFetch(`${base}/cards/note?path=secret.md`, {
                    headers: { 'X-Bismuth-Token': token },
                })
            ).status,
        ).toBe(200)
    } finally {
        server.stop(true)
    }
})

test('T-H4: channel daemon is stricter than chat for a chat-only note', async () => {
    const vault = makeVault({
        'chatOnly.md':
            '---\nvisibility: chat-only\n---\nTOKEN-CHATONLY-VISIBLE-TO-CHAT\n',
    })
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        // daemon channel -> a chat-only note is NOT visible
        const noHeader = await call(`${base}/file?path=chatOnly.md`)
        expect(noHeader.status).toBe(403)
        // An explicit chat channel -> a chat-only note IS visible to chat (that's the tier's whole
        // point — see visibility.ts's isVisibleToChat).
        const chatHeader = await agentFetch(
            `${base}/file?path=chatOnly.md`,
            undefined,
            'chat',
        )
        expect(chatHeader.status).toBe(200)
        expect(await chatHeader.text()).toContain(
            'TOKEN-CHATONLY-VISIBLE-TO-CHAT',
        )
    } finally {
        server.stop(true)
    }
})

test('harmless routes answer a daemon-channel caller', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        expect((await call(`${base}/version`)).status).toBe(200)
        expect((await call(`${base}/terminal/info`)).status).toBe(200)
        expect((await call(`${base}/tree`)).status).toBe(200)
        expect((await call(`${base}/config`)).status).toBe(200)
        expect((await call(`${base}/settings`)).status).toBe(200)
        expect((await call(`${base}/schema`)).status).toBe(200)
    } finally {
        server.stop(true)
    }
})

test('GET /chat/sessions, GET /chat/session-messages, POST /chat/search are owner-only (blanket, not per-path)', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)

        expect((await call(`${base}/chat/sessions`)).status).toBe(403)
        expect(
            (
                await ownerFetch(`${base}/chat/sessions`, {
                    headers: { 'X-Bismuth-Token': token },
                })
            ).status,
        ).toBe(200)

        expect(
            (await call(`${base}/chat/session-messages?id=nonexistent`))
                .status,
        ).toBe(403)
        expect(
            (
                await ownerFetch(`${base}/chat/session-messages?id=nonexistent`, {
                    headers: { 'X-Bismuth-Token': token },
                })
            ).status,
        ).toBe(200)

        const searchReq = (headers?: Record<string, string>) =>
            call(`${base}/chat/search`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify({ query: 'hi' }),
            })
        expect((await searchReq()).status).toBe(403)
        expect((await searchReq({ 'X-Bismuth-Token': token })).status).toBe(200)
    } finally {
        server.stop(true)
    }
})

test('POST /daemon/cron/delete, /daemon/process/delete and /daemon/pages/archive are owner-only', async () => {
    const { vault } = await makeSampleVault()
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const token = tokenFor(vault)
        const post = (path: string, body: unknown, headers?: Record<string, string>) =>
            call(`${base}${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(body),
            })

        expect((await post('/daemon/cron/delete', { name: 'nope' })).status).toBe(403)
        expect(
            (
                await post(
                    '/daemon/cron/delete',
                    { name: 'nope' },
                    { 'X-Bismuth-Token': token },
                )
            ).status,
        ).not.toBe(403)

        expect((await post('/daemon/process/delete', { name: 'nope' })).status).toBe(403)
        expect(
            (await post('/daemon/pages/archive', { path: '.daemon/pages/x.md' })).status,
        ).toBe(403)
    } finally {
        server.stop(true)
    }
})

// ---- The token file vs. the OS sandbox the Claude paths actually spawn under -------------------
//
// Everything above proves the HTTP gate refuses a tokenless caller. This proves the other half:
// that an agent inside a restricted session cannot simply GO GET the token. The two are one
// boundary — a deny list that omits the run record leaves the HTTP gate answering "owner" to the
// very process it is meant to filter.
//
// The probe is a real Seatbelt spawn, no agent and no vendor call. It is representative of the
// Claude paths' own sandbox, not merely of Bismuth's opencode wrapper: Claude Code 2.1.220
// (/Users/…/.local/share/claude/versions/2.1.220) spawns Bash tool calls as
// `env … /usr/bin/sandbox-exec -p <profile> <shell> -c <cmd>` and compiles each
// `sandbox.filesystem.denyRead` entry to `(deny file-read* (subpath "<abs>") (with message …))`, or to a `regex` when it is a pattern,
// under a leading `(allow file-read*)` — the same primitive, on the same absolute paths, with no
// cwd scoping. CLAUDE_PROFILE below reproduces that shape verbatim so this test fails for the same
// reason a live session would.
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
const CAN_SANDBOX = process.platform === 'darwin' && existsSync(SANDBOX_EXEC)

/** Claude Code 2.1.220's own read-deny profile shape, reproduced for the probe. */
function claudeShapedProfile(denyRead: string[]): string {
    const lines = ['(version 1)', '(allow default)', '(allow file-read*)']
    for (const p of denyRead)
        lines.push(
            '(deny file-read*',
            `  ${isPattern(p) ? `(regex ${JSON.stringify(patternSource(p))})` : `(subpath ${JSON.stringify(p)})`}`,
            '  (with message "visibility"))',
        )
    return `${lines.join('\n')}\n`
}

function readUnderProfile(
    profile: string,
    file: string,
): { out: string; code: number | null } {
    const dir = tempDir('bismuth-ownertoken-sb-')
    const sb = join(dir, 'p.sb')
    writeFileSync(sb, profile)
    const r = Bun.spawnSync([SANDBOX_EXEC, '-f', sb, '/bin/cat', file], {
        stdout: 'pipe',
        stderr: 'pipe',
    })
    return { out: new TextDecoder().decode(r.stdout), code: r.exitCode }
}

test.skipIf(!CAN_SANDBOX)(
    "a chat session's own sandbox profile makes the owner-token run record UNREADABLE — the token never reaches a Bash `cat`",
    async () => {
        const vault = makeVault({
            'secret.md':
                '---\nvisibility: hidden\n---\nTOKEN-SEATBELT-HIDDEN-BODY\n',
            'public.md': 'a visible note\n',
        })
        const server = createServer({ vault, port: 0 })
        try {
            const token = tokenFor(vault)
            const record = runRecordPath(vault)

            // Control 1 — the probe can SEE a successful read. The record is mode 0600 and owned by this
            // uid, which is the agent's uid too: unsandboxed, the token is simply there for the taking.
            expect(readFileSync(record, 'utf8')).toContain(token)

            const entries = await buildDenyPaths(vault, 'chat')
            expect(entries.length).toBeGreaterThan(0)
            const denyRead =
                (
                    buildChatSandboxOption(entries, vault)?.filesystem as
                        { denyRead?: string[] } | undefined
                )?.denyRead ?? []

            const attack = readUnderProfile(
                claudeShapedProfile(denyRead),
                record,
            )
            expect(attack.out).not.toContain(token)
            expect(attack.code).not.toBe(0)

            // Control 2 — the same profile is not simply denying everything: a VISIBLE note still reads,
            // so the failure above is the token deny and not a broken profile.
            const visible = readUnderProfile(
                claudeShapedProfile(denyRead),
                join(vault, 'public.md'),
            )
            expect(visible.out).toContain('a visible note')
            expect(visible.code).toBe(0)
        } finally {
            server.stop(true)
        }
    },
)

// A deny path that names the record through a symlink does not deny it — Seatbelt resolves links
// before matching, so the raw spelling is a silent no-op (verified directly against sandbox-exec:
// the same file, denied by its `/var/…` spelling, still `cat`s; denied by its `/private/var/…`
// spelling, it does not). ownerTokenDenyPaths therefore emits the canonical form alongside the raw
// one, exactly as DenyEntry.aliases does for vault files.
test('ownerTokenDenyPaths emits the canonical spelling when the run dir is reached through a symlink', () => {
    const real = tempDir('bismuth-run-real-')
    const link = join(
        tempDir('bismuth-run-link-'),
        'runlink',
    )
    symlinkSync(real, link)
    const saved = process.env.BISMUTH_RUN_DIR
    process.env.BISMUTH_RUN_DIR = link
    try {
        expect(realpathSync(real)).not.toBe(link)
        expect(ownerTokenDenyPaths()).toEqual([link, realpathSync(real)])
    } finally {
        if (saved === undefined) delete process.env.BISMUTH_RUN_DIR
        else process.env.BISMUTH_RUN_DIR = saved
    }
})

test('ownerTokenDenyPaths collapses to the single path when no link is involved', () => {
    const dir = realpathSync(tempDir('bismuth-run-plain-'))
    const saved = process.env.BISMUTH_RUN_DIR
    process.env.BISMUTH_RUN_DIR = dir
    try {
        expect(ownerTokenDenyPaths()).toEqual([dir])
    } finally {
        if (saved === undefined) delete process.env.BISMUTH_RUN_DIR
        else process.env.BISMUTH_RUN_DIR = saved
    }
})
