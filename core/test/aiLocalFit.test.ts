// Every ai feature on the vault's local model: what it sends fits the loaded window, turns go one at a
// time, and an image never reaches a model that cannot read it. A stand-in LM Studio lists the models;
// the turns themselves are captured.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault, tempDir } from './helpers'
import { parseLlamaCppVision, parseOllamaVision } from '../src/agentBackends/contextWindow'
import { isTurnFolder, resolveLocalSpawn, setTurnVault } from '../src/agentBackends/localModelProbe'
import { linesOf, runHeadlessTurn } from '../src/chatProviders/headlessTurn'
import { codexTurnOpening } from '../src/chatProviders/codex/codexBudget'
import { sizeGooseChat } from '../src/chatProviders/acp/gooseSizing'
import { buildOpencodeConfig } from '../src/chatProviders/opencode/opencodeConfig'
import { opencodeLocalProviderBlock } from '../src/agentBackends/localModel'
import { aiEngine, charBudget, packTurns, textBudget, turnRoom, type AiEngine } from '../src/aiTurn'
import { aiTranscribe } from '../src/aiTranscribe'
import { askVault } from '../src/askVault'
import type { HeadlessTurn } from '../src/chatProviders/headlessTurn'
import { CLAUDE_TURN_OPENING_TOKENS, claudeTurnEnv } from '../src/chatProviders/claudeBudget'
import { nameClustersWithAi } from '../src/clusterNamesAi'
import { byRank, excerptOf, findAi, splitForTurns } from '../src/findAi'
import type { GraphData } from '../src/graph'
import { describeImage, imageDescribeDeps } from '../src/imageDescribe'
import { suggestLinkFixes } from '../src/linkFix/suggest'
import type { LinkProblem } from '../src/linkFix/types'
import { buildSummaries } from '../src/noteSummaries'
import { aiMatchPages } from '../src/pdfMergeAi'
import { promptSearch, searchPromptDeps } from '../src/searchPrompt'

const WINDOW = 8192
let server: ReturnType<typeof Bun.serve>
let loads: string[] = []
let lazyLoaded = false

beforeAll(() => {
    server = Bun.serve({
        port: 0,
        fetch: async req => {
            const path = new URL(req.url).pathname
            if (path === '/api/v0/models')
                return Response.json({
                    data: [
                        { id: 'eyes', type: 'vlm', state: 'loaded', loaded_context_length: WINDOW },
                        { id: 'words', type: 'llm', state: 'loaded', loaded_context_length: WINDOW },
                        { id: 'tiny', type: 'llm', state: 'loaded', loaded_context_length: 600 },
                        { id: 'blind', type: 'llm', state: 'not-loaded' },
                        { id: 'lazy', type: 'llm', state: lazyLoaded ? 'loaded' : 'not-loaded', loaded_context_length: lazyLoaded ? WINDOW : undefined },
                    ],
                })
            if (path === '/v1/chat/completions') {
                loads.push(((await req.json()) as { model: string }).model)
                lazyLoaded = true
                return Response.json({ choices: [] })
            }
            return new Response('no', { status: 404 })
        },
    })
})
afterAll(() => server.stop(true))
beforeEach(() => {
    loads = []
    lazyLoaded = false
})

const vaultOn = (model: string, files: Record<string, string> = {}, provider = 'claude') =>
    makeVault({
        ...files,
        '.settings': `chat:\n  provider: ${provider}\nlocalModel:\n  enabled: true\n  url: http://localhost:${server.port}\n  model: ${model}\n`,
    })

/** A turn runner that records each turn and how many ran at once. */
function recorder(reply: (t: HeadlessTurn) => string) {
    const turns: HeadlessTurn[] = []
    let running = 0
    const r = { turns, most: 0, runTurn: async (t: HeadlessTurn) => {
        turns.push(t)
        r.most = Math.max(r.most, ++running)
        await Bun.sleep(2)
        running--
        return reply(t)
    } }
    return r
}
const installed = () => ['claude', 'opencode'] as const
/** Tokens a prompt takes beside claude's opening, leaving a quarter of the window for the reply. */
const ROOM = WINDOW * 0.75 - CLAUDE_TURN_OPENING_TOKENS
const fits = (turns: HeadlessTurn[]) => {
    expect(turns.length).toBeGreaterThan(0)
    for (const t of turns) expect(Buffer.byteLength(t.text) / 3.5).toBeLessThanOrEqual(ROOM)
}

describe('aiEngine', () => {
    test('off: the feature limit alone, several turns at once, the model as asked', async () => {
        const e = await aiEngine({ vault: '/v', chatProvider: 'claude', model: 'haiku' }, { installed })
        expect(e).toMatchObject({ backend: 'claude', model: 'haiku', local: null, room: null })
        expect(textBudget(e, 100, 'xxxx').max).toBe(100)
    })

    test('on: the window less the opening and the reply, one turn, and a cloud model name dropped', async () => {
        const e = await aiEngine({ vault: vaultOn('words'), chatProvider: 'claude', model: 'haiku' }, { installed })
        expect(e).toEqual({ backend: 'claude', local: { model: 'words', window: WINDOW }, room: ROOM, reply: WINDOW / 4, atOnce: 1 })
        const oc = await aiEngine({ vault: vaultOn('words'), chatProvider: 'opencode', model: () => 'eyes' }, { installed })
        expect(oc).toMatchObject({ model: 'local/eyes', local: { model: 'eyes' } })
    })

    test('a model that is not loaded is loaded first, so its window is known', async () => {
        const e = await aiEngine({ vault: vaultOn('lazy'), chatProvider: 'claude' }, { installed })
        expect(loads).toEqual(['lazy'])
        expect(e.room).toBe(ROOM)
    })

    test('a window too small, a server that is down and a model that cannot read images say so', async () => {
        const said = (vault: string, images = false) =>
            aiEngine({ vault, chatProvider: 'claude', images }, { installed }).then(() => 'ran', e => `${e.code} ${e.message}`)
        expect(await said(vaultOn('tiny'))).toMatch(/AI_UNAVAILABLE tiny is loaded with a 600-token context window, too small/)
        const down = makeVault({ '.settings': 'localModel:\n  enabled: true\n  url: http://127.0.0.1:9\n' })
        expect(await said(down)).toMatch(/AI_UNAVAILABLE No local model server answered/)
        expect(await said(vaultOn('words'), true)).toMatch(/AI_UNAVAILABLE words, your local model, cannot read images/)
        expect(await said(vaultOn('eyes'), true)).toBe('ran')
        expect(await said(vaultOn('blind'), true)).toMatch(/blind, your local model, cannot read images/)
        expect(loads).toEqual([])
    })

    test('the turn folder opens on the model its text was sized for', async () => {
        const dir = tempDir('bismuth-turn-')
        setTurnVault(dir, vaultOn('lazy'), 'local/words')
        const found = await resolveLocalSpawn('claude', dir)
        expect(found).toMatchObject({ kind: 'ready', local: { model: 'words' } })
        expect(isTurnFolder(dir)).toBe(true)
    })

    test("codex's opening grows with the user's own AGENTS.md", () => {
        expect(codexTurnOpening(7_496)).toBe(3_805)
        expect(codexTurnOpening(30_000)).toBeGreaterThan(10_000)
    })
})

describe('budgets', () => {
    test('a local budget counts bytes and cuts on a character', () => {
        const e = { room: 10, local: { model: 'm', window: 99 } } as AiEngine
        const b = textBudget(e, 1000, 'abcde')
        expect(b.max).toBe(30)
        expect(b.size('мир')).toBe(6)
        expect(b.cut('мирмир', 5)).toBe('ми')
        expect(() => textBudget(e, 1000, 'x'.repeat(40))).toThrow('too small')
    })

    test('turns are packed up to the size and the count; a large item goes alone', () => {
        const pack = (items: string[], max: number, most: number) => packTurns(items, charBudget(max), most, t => t)
        expect(pack(['a', 'b', 'c'], 10, 2)).toEqual([['a', 'b'], ['c']])
        expect(pack(['a', 'yyyyyyy', 'b'], 5, 9)).toEqual([['a'], ['yyyyyyy'], ['b']])
    })

    test('opencode is also bounded by where it compacts', () => {
        expect(turnRoom('claude', 32_768, 1000)).toBe(24_576 - 1000)
        expect(turnRoom('opencode', 32_768, 1000)).toBe(16_768 - 1000)
    })

    test('a text is split between lines, and the parts are the text', () => {
        const text = 'one\ntwo\nthree\n' + 'x'.repeat(25) + '\nend'
        const parts = splitForTurns(text, charBudget(10))
        expect(parts.map(p => p.text).join('')).toBe(text)
        expect(parts[0]).toEqual({ from: 0, text: 'one\ntwo\n' })
        for (const p of parts) expect(text.slice(p.from, p.from + p.text.length)).toBe(p.text)
    })
})

describe('excerpts', () => {
    test('a match deep in a long line keeps the text around it', () => {
        const text = `${'a '.repeat(5000)}the heron nests here ${'b '.repeat(5000)}\nend`
        const from = text.indexOf('heron')
        const got = excerptOf(text, [{ from, to: from + 5, text: 'heron' }], charBudget(200))
        expect(got).toContain('the heron nests here')
        expect(got.length).toBeLessThanOrEqual(200)
    })

    test('every match keeps a place when their lines do not fit together', () => {
        const text = Array.from({ length: 5 }, (_, i) => `${'x'.repeat(400)} key${i} ${'y'.repeat(400)}`).join('\n')
        const matches = [4, 0, 2].map(i => ({ from: text.indexOf(`key${i}`), to: text.indexOf(`key${i}`) + 4, text: `key${i}` }))
        const got = excerptOf(text, matches, charBudget(300))
        for (const k of ['key0', 'key2', 'key4']) expect(got).toContain(k)
        expect(got.length).toBeLessThanOrEqual(300)
    })

    test('with more matches than room, the best ones stay', () => {
        const text = Array.from({ length: 20 }, (_, i) => `hit${String(i).padStart(2, '0')}${'z'.repeat(60)}`).join('\n')
        const at = (i: number) => ({ from: i * 66, to: i * 66 + 65, text: text.slice(i * 66, i * 66 + 65) })
        const got = excerptOf(text, [19, 3, ...Array.from({ length: 18 }, (_, i) => i).filter(i => i !== 3), 18].map(at), charBudget(200))
        expect(got).toContain('hit19')
        expect(got).toContain('hit03')
        expect(got.length).toBeLessThanOrEqual(200)
    })

    test('hits are taken best first from every part', () => {
        expect(byRank([['a1', 'a2'], [], ['c1']])).toEqual(['a1', 'c1', 'a2'])
    })
})

describe('text features fit the window', () => {
    const long = (n: number, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i} of a note about gardens and rivers`).join('\n')

    test('ask sends what fits', async () => {
        const vault = vaultOn('words')
        const docs = Array.from({ length: 6 }, (_, i) => ({ path: `n${i}.md`, layer: 'note' as const, text: long(240), summary: `note ${i}` }))
        const r = recorder(() => '{"answer": "yes", "sources": []}')
        const out = await askVault({ vault, question: 'q', docs, chatProvider: 'claude' }, { installed, runTurn: r.runTurn })
        fits(r.turns)
        expect(out.read[0]).toMatchObject({ path: 'n0.md', whole: true })
        expect(out.read.some(d => !d.whole)).toBe(true)
        expect(r.turns[0]).toMatchObject({ vault, think: false })
    })

    test('find reads a long note in parts and places each passage in the whole note', async () => {
        const text = `${long(1600)}\nthe heron stands in the reeds\n`
        const r = recorder(t => (t.text.includes('heron stands') ? 'the heron stands in the reeds' : 'NONE'))
        const out = await findAi({ vault: vaultOn('words'), query: 'bird', text, chatProvider: 'claude' }, { installed, runTurn: r.runTurn })
        fits(r.turns)
        expect(r.turns.length).toBeGreaterThan(2)
        expect(r.most).toBe(1)
        expect(out.matches).toEqual([{ from: text.indexOf('the heron'), to: text.length - 1, text: 'the heron stands in the reeds' }])
    })

    test('a question about a long note is answered from the lines its parts point at', async () => {
        const text = `${long(1600)}\nthe heron stands in the reeds at dawn\n`
        const r = recorder(t =>
            t.text.includes('Reply with ONLY a JSON object')
                ? JSON.stringify({ answer: 'In the reeds.', passages: ['in the reeds at dawn'] })
                : t.text.includes('heron stands') ? 'the heron stands' : 'NONE',
        )
        const out = await findAi({ vault: vaultOn('words'), query: 'where?', text, ask: true, chatProvider: 'claude' }, { installed, runTurn: r.runTurn })
        fits(r.turns)
        expect(r.turns.at(-1)!.text).toContain('<document>\nthe heron stands in the reeds at dawn\n</document>')
        expect(out).toMatchObject({ answer: 'In the reeds.', matches: [{ text: 'in the reeds at dawn' }] })
        const none = await findAi({ vault: vaultOn('words'), query: 'where?', text, ask: true, chatProvider: 'claude' }, { installed, runTurn: async () => 'NONE' })
        expect(none).toMatchObject({ answer: "This note doesn't say.", matches: [] })
    })

    test('summaries go a few notes at a time, one turn at once, a long note cut and marked partial', async () => {
        const texts: Record<string, string> = { 'long.md': long(1600) }
        for (let i = 0; i < 12; i++) texts[`s${i}.md`] = `small note ${i}`
        const r = recorder(t => [...t.text.matchAll(/<note path="([^"]+)">/g)].map(m => JSON.stringify({ path: m[1], summary: 's', points: [] })).join('\n'))
        const file = join(tempDir('bismuth-sum-'), 's.jsonl')
        const out = await buildSummaries(
            { vault: vaultOn('words'), paths: Object.keys(texts), readText: async p => texts[p]!, chatProvider: 'claude', file },
            { installed, runTurn: r.runTurn },
        )
        fits(r.turns)
        expect(r.most).toBe(1)
        expect(out).toMatchObject({ summarised: 13, failed: 0 })
        const partial = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(s => s.partial)
        expect(partial.map(s => s.path)).toEqual(['long.md'])
    })

    test('find picks the best of more hits than it returns, from any part', async () => {
        const text = `heron\n${long(1600)}\nthe heron stands in the reeds\n`
        let pick = () => 'the heron stands in the reeds'
        const r = recorder(t => {
            const doc = t.text.split('<document>\n')[1]!.split('\n</document>')[0]!
            const lines = doc.split('\n')
            // the turn over the hits alone
            if (lines.includes('heron') && doc.length < 2000) return pick()
            return doc.includes('heron stands') ? 'the heron stands in the reeds' : lines.slice(0, 3).join('\n')
        })
        const out = await findAi({ vault: vaultOn('words'), query: 'bird', text, chatProvider: 'claude' }, { installed, runTurn: r.runTurn })
        fits(r.turns)
        expect(out.matches.map(m => m.text)).toEqual(['the heron stands in the reeds'])
        // every part was read: a pick that fails keeps what they found
        pick = () => { throw new Error('late') }
        const kept = await findAi({ vault: vaultOn('words'), query: 'bird', text, chatProvider: 'claude' }, { installed, runTurn: r.runTurn })
        expect(kept.matches).toHaveLength(5)
    })

    test('a cut summary reply keeps the notes it finished', async () => {
        const file = join(tempDir('bismuth-sum-'), 's.jsonl')
        const line = (p: string) => JSON.stringify({ path: p, summary: 's', points: [] })
        const runTurn = async () => { throw Object.assign(new Error('cut'), { code: 'TURN_CUT', said: `${line('a.md')}\n${line('b.md')}\n{"path": "c` }) }
        const out = await buildSummaries({ vault: vaultOn('words'), paths: ['a.md', 'b.md', 'c.md'], readText: async p => p, chatProvider: 'claude', file }, { installed, runTurn })
        expect(out).toMatchObject({ summarised: 2, failed: 1 })
    })

    test('an Ollama model that cannot read images is refused before it is loaded', async () => {
        const seen: string[] = []
        const ollama = Bun.serve({ port: 0, fetch: async req => {
            const path = new URL(req.url).pathname
            seen.push(path)
            if (path === '/api/tags' || path === '/v1/models') return Response.json({ models: [{ name: 'txt:latest', model: 'txt:latest' }], data: [{ id: 'txt:latest' }] })
            if (path === '/api/ps') return Response.json({ models: [] })
            if (path === '/api/version') return Response.json({ version: '0.9' })
            if (path === '/api/show') return Response.json({ capabilities: ['completion'] })
            return new Response('no', { status: 404 })
        } })
        try {
            const vault = makeVault({ '.settings': `localModel:\n  enabled: true\n  url: http://localhost:${ollama.port}\n  model: txt\n` })
            await expect(aiEngine({ vault, chatProvider: 'claude', images: true }, { installed })).rejects.toThrow('cannot read images')
            expect(seen).toContain('/api/show')
            expect(seen.filter(p => /generate|chat/.test(p))).toEqual([])
        } finally {
            ollama.stop(true)
        }
    })

    test('ask sends the first document cut, beside the summaries of the rest', async () => {
        const docs = Array.from({ length: 6 }, (_, i) => ({ path: `n${i}.md`, layer: 'note' as const, text: long(1600), summary: `about thing ${i}` }))
        const r = recorder(() => '{"answer": "yes", "sources": []}')
        await askVault({ vault: vaultOn('words'), question: 'q', docs, chatProvider: 'claude' }, { installed, runTurn: r.runTurn })
        fits(r.turns)
        expect(r.turns[0]!.text).toContain('line 0 of a note')
        for (let i = 0; i < 6; i++) expect(r.turns[0]!.text).toContain(`summary: about thing ${i}`)
    })

    test('with nothing to ask, no model is loaded and a server that is down is no error', async () => {
        const vault = vaultOn('lazy')
        const file = join(tempDir('bismuth-sum-'), 's.jsonl')
        const reply = () => JSON.stringify({ path: 'a.md', summary: 's', points: [] })
        const build = (v: string, provider = installed) =>
            buildSummaries({ vault: v, paths: ['a.md'], readText: async () => 'text', chatProvider: 'claude', file }, { installed: provider, runTurn: async () => reply() })
        expect(await build(vault)).toMatchObject({ summarised: 1 })
        lazyLoaded = false
        loads = []
        expect(await build(vault)).toMatchObject({ summarised: 0, unchanged: 1, backend: 'claude' })
        const down = makeVault({ '.settings': 'localModel:\n  enabled: true\n  url: http://127.0.0.1:9\n' })
        expect(await build(down)).toMatchObject({ unchanged: 1 })
        expect(await suggestLinkFixes({ vault: down, problems: [], visible: [], readText: async () => '', chatProvider: 'claude' }, { installed })).toMatchObject({ suggestions: [] })
        expect(
            await nameClustersWithAi({ vault: down, graph: { nodes: [], edges: [] } as unknown as GraphData, allowed: () => true, chatProvider: 'claude', file: join(tempDir('bismuth-cl-'), 'c.json') }, { installed }),
        ).toMatchObject({ named: 0, backend: 'claude' })
        expect(loads).toEqual([])
    })

    test('a summary of a cut note is written again once a turn holds more of it', async () => {
        const file = join(tempDir('bismuth-sum-'), 's.jsonl')
        const text = long(800)
        const sent: number[] = []
        const build = (vault: string) =>
            buildSummaries(
                { vault, paths: ['a.md'], readText: async () => text, chatProvider: 'claude', file },
                { installed, runTurn: async t => (sent.push(t.text.length), JSON.stringify({ path: 'a.md', summary: 's', points: [] })) },
            )
        expect(await build(vaultOn('words'))).toMatchObject({ summarised: 1 })
        expect(JSON.parse(readFileSync(file, 'utf8')).partial).toBe(true)
        expect(await build(vaultOn('words'))).toMatchObject({ summarised: 0, unchanged: 1 })
        const cloud = makeVault({})
        expect(await build(cloud)).toMatchObject({ summarised: 1, unchanged: 0 })
        expect(sent[1]).toBeGreaterThan(text.length)
        expect(JSON.parse(readFileSync(file, 'utf8')).partial).toBeUndefined()
        expect(await build(cloud)).toMatchObject({ summarised: 0, unchanged: 1 })
    })

    test('link suggestions', async () => {
        const problems = Array.from({ length: 80 }, (_, i) => ({ id: `p${i}`, kind: 'lonely note', path: `n${i}.md`, target: '' }) as unknown as LinkProblem)
        const r = recorder(t => [...t.text.matchAll(/<problem id="([^"]+)"/g)].map(m => JSON.stringify({ id: m[1], pick: 1, reason: 'x' })).join('\n'))
        const out = await suggestLinkFixes(
            {
                vault: vaultOn('words'),
                problems,
                visible: [...problems.map(p => p.path), 'other.md'],
                readText: async () => long(40),
                candidates: async () => ['other.md'],
                chatProvider: 'claude',
            },
            { installed, runTurn: r.runTurn },
        )
        fits(r.turns)
        expect(r.turns.length).toBeGreaterThan(1)
        expect(r.most).toBe(1)
        expect(out.suggestions).toHaveLength(80)
    })

    test('cluster names', async () => {
        const nodes = Array.from({ length: 900 }, (_, i) => ({
            id: `n${i}`,
            label: `a note with quite a long title ${i}`,
            kind: 'note',
            communityPath: [i % 30],
            communityPathLabels: [`c${i % 30}`],
        }))
        const r = recorder(t => [...t.text.matchAll(/## cluster (\S+)/g)].map(m => JSON.stringify({ id: m[1], name: 'garden' })).join('\n'))
        const out = await nameClustersWithAi(
            { vault: vaultOn('words'), graph: { nodes, edges: [] } as unknown as GraphData, allowed: () => true, chatProvider: 'claude', file: join(tempDir('bismuth-cl-'), 'c.json') },
            { installed, runTurn: r.runTurn },
        )
        fits(r.turns)
        expect(r.most).toBe(1)
        expect(out).toMatchObject({ named: 30, failed: 0 })
    })
})

describe('image features and ask ai search follow the local model', () => {
    const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const withPng = (model: string, provider?: string) => {
        const vault = vaultOn(model, {}, provider)
        writeFileSync(join(vault, 'a.png'), PNG)
        return vault
    }

    test('transcription', async () => {
        const vault = withPng('eyes')
        const r = recorder(() => 'page text')
        const images = [{ page: 1, path: join(vault, 'a.png') }]
        const target = { vault, provider: 'auto', chatProvider: 'claude' }
        expect(await aiTranscribe(images, target, { installed, runTurn: r.runTurn })).toEqual([{ page: 1, text: 'page text' }])
        expect(r.turns[0]).toMatchObject({ vault, backend: 'claude' })
        const err = await aiTranscribe(images, { ...target, vault: withPng('words') }, { installed, runTurn: r.runTurn }).catch(e => e)
        expect(err.message).toContain('cannot read images')
        expect(r.turns).toHaveLength(1)
    })

    test('page matching refuses a model that cannot read images before it draws', async () => {
        const target = { vault: vaultOn('words'), provider: 'auto', chatProvider: 'claude' }
        const err = await aiMatchPages(new Uint8Array(), new Uint8Array(), { target }, { installed, runTurn: async () => '[]' }).catch(e => e)
        expect(err.message).toContain('cannot read images')
    })

    test('an image is described by the local model, on a backend that can run it, without Claude Code', async () => {
        const before = { ...imageDescribeDeps }
        const r = recorder(() => 'a red barn')
        imageDescribeDeps.whichClaude = () => null
        try {
            // gemini cannot run a local model: the next installed backend that can does
            const vault = withPng('eyes', 'gemini')
            imageDescribeDeps.local = { installed: () => ['gemini', 'opencode'], runTurn: r.runTurn }
            expect((await describeImage(vault, 'a.png')).description).toBe('a red barn')
            expect(r.turns[0]).toMatchObject({ backend: 'opencode', vault, images: [{ media_type: 'image/png' }] })
            const blind = withPng('words')
            const err = await describeImage(blind, 'a.png').catch(e => e)
            expect(err.message).toContain('words, your local model, cannot read images')
            expect(existsSync(join(blind, 'a.png.md'))).toBe(false)
        } finally {
            Object.assign(imageDescribeDeps, before)
        }
    })

    test('ask ai search runs on it, sized to it, and an unusable answer is an error', async () => {
        const before = { ...searchPromptDeps }
        const notes = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`heron ${i}.md`, `heron ${i} stands in the reeds\n${'river '.repeat(300)}`]))
        const vault = vaultOn('words', notes)
        let reply = JSON.stringify({ results: [{ path: 'heron 1.md', quote: 'stands in the reeds' }] })
        const r = recorder(t => reply.replace('heron 1.md', /--- path: (.+?) ---/.exec(t.text)![1]!))
        searchPromptDeps.whichClaude = () => null
        searchPromptDeps.runModel = async () => {
            throw new Error('the cloud model was asked')
        }
        searchPromptDeps.local = { installed, runTurn: r.runTurn }
        try {
            const found = await promptSearch(vault, 'where does the heron stand')
            expect(found).toHaveLength(1)
            fits(r.turns)
            reply = 'I could not say'
            expect((await promptSearch(vault, 'where does the heron stand').catch(e => e)).code).toBe('AI_UNREADABLE')
        } finally {
            Object.assign(searchPromptDeps, before)
        }
    })
})

describe('what a server says about images', () => {
    test('llama.cpp and Ollama', () => {
        expect(parseLlamaCppVision({ modalities: { vision: true } })).toBe(true)
        expect(parseLlamaCppVision({})).toBeUndefined()
        expect(parseOllamaVision({ capabilities: ['completion'] })).toBe(false)
        expect(parseOllamaVision({ capabilities: ['completion', 'vision'] })).toBe(true)
        expect(parseOllamaVision(null)).toBeUndefined()
    })

    test('opencode is told a model reads images unless the server says it cannot', () => {
        const block = opencodeLocalProviderBlock({ url: 'http://x', model: '', apiKey: '' }, 'a', ['a', 'b'], {}, { b: false })
        const models = block.models as Record<string, { modalities?: { input: string[] } }>
        expect(models.a!.modalities?.input).toContain('image')
        expect(models.b!.modalities).toBeUndefined()
    })

    test('a claude turn keeps the quarter its text was sized to leave', () => {
        expect(claudeTurnEnv(WINDOW)).toEqual({
            CLAUDE_CODE_MAX_OUTPUT_TOKENS: '2048',
            CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE: '8192',
            MAX_THINKING_TOKENS: '0',
            CLAUDE_CODE_EFFORT_LEVEL: 'unset',
        })
    })
})

test('a reply that stopped at its limit is an error, never a finished answer', async () => {
    const backend = {
        sendMessage: ({ sink }: { sink: (f: unknown) => void }) => {
            sink({ type: 'assistant-text', text: 'half a page' })
            sink({ type: 'result', isError: false, numTurns: 1, costUsd: null, cut: true })
        },
        closeChat() {},
        setPrivate() {},
    }
    const said = runHeadlessTurn({ backend: 'goose', cwd: tempDir('bismuth-cut-'), text: 'x' }, { backends: { goose: backend } as never })
    await expect(said).rejects.toThrow('ran out of room before it finished')

    // One answer per line: the finished lines count.
    backend.sendMessage = ({ sink }) => {
        sink({ type: 'assistant-text', text: 'one\ntwo\nthr' })
        sink({ type: 'result', isError: false, numTurns: 1, costUsd: null, cut: true })
    }
    const run = linesOf(t => runHeadlessTurn(t, { backends: { goose: backend } as never }))
    expect(await run({ backend: 'goose', cwd: tempDir('bismuth-cut-'), text: 'x' })).toBe('one\ntwo\n')
    await expect(linesOf(async () => { throw new Error('down') })({} as HeadlessTurn)).rejects.toThrow('down')
})

describe('a one-turn folder opens without tools', () => {
    test('whatever the server says of the window', async () => {
        const input = {
            local: { lm: { url: 'http://x', model: '', apiKey: '' }, model: 'm', models: ['m'], windows: {} },
            servers: [],
            limits: [],
            oneTurn: true,
            mcp: { command: ['mcp'], environment: {} },
        }
        for (const profile of ['default', 'compact'] as const) {
            const cfg = buildOpencodeConfig({ ...input, profile, permissionMode: 'default' }) as { mcp?: unknown; permissions: unknown[] }
            expect(cfg.mcp).toBeUndefined()
            expect(cfg.permissions.at(-1)).toEqual({ action: '*', resource: '*', effect: 'deny' })
        }
        const v1 = buildOpencodeConfig({ ...input, profile: 'default' }) as Record<string, unknown>
        expect(v1).toMatchObject({ permission: { '*': 'deny' } })
        expect(v1.permissions).toBeUndefined()

        const local = { model: 'm', windows: {}, env: {} } as unknown as Parameters<typeof sizeGooseChat>[0]['local']
        const sized = await sizeGooseChat({ bin: '/none', local, baseEnv: {}, instructions: '', mcpBin: null, confinement: { kind: 'open' }, oneTurn: true })
        expect(sized).toMatchObject({ kind: 'ready', profile: 'turn' })
        expect(claudeTurnEnv(undefined)).toEqual({ MAX_THINKING_TOKENS: '0', CLAUDE_CODE_EFFORT_LEVEL: 'unset' })
    })

    test('opencode: every tool denied, no Bismuth server, the reply held to a quarter of the window', () => {
        const cfg = buildOpencodeConfig({
            local: { lm: { url: 'http://x', model: '', apiKey: '' }, model: 'm', models: ['m'], windows: { m: WINDOW } },
            servers: [],
            limits: [],
            profile: 'compact',
            oneTurn: true,
            mcp: { command: ['mcp'], environment: {} },
            permissionMode: 'default',
        }) as { mcp?: unknown; permissions: unknown[]; provider: { local: { models: { m: { limit: unknown } } } } }
        expect(cfg.mcp).toBeUndefined()
        expect(cfg.permissions.at(-1)).toEqual({ action: '*', resource: '*', effect: 'deny' })
        expect(cfg.provider.local.models.m.limit).toEqual({ context: WINDOW, output: WINDOW / 4 })
    })

    test('goose: its own extension off and the reply held to a quarter, with nothing measured', async () => {
        const local = { model: 'm', windows: { m: WINDOW }, env: { GOOSE_MODEL: 'm' } } as unknown as Parameters<typeof sizeGooseChat>[0]['local']
        const sized = await sizeGooseChat({ bin: '/none', local, baseEnv: {}, instructions: '', mcpBin: null, confinement: { kind: 'open' }, oneTurn: true })
        if (sized.kind !== 'ready') throw new Error(sized.message)
        expect(sized.profile).toBe('turn')
        expect(sized.local.env).toMatchObject({ GOOSE_MODEL: 'm', GOOSE_MAX_TOKENS: '2048' })
        expect(JSON.parse(sized.local.env.EXTENSIONS!).developer.enabled).toBe(false)
    })
})
