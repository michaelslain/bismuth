import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gatherAskDocs } from '../src/askVault'
import { inkBands, inkToPngs } from '../src/drawing/inkRaster'
import { AppError } from '../src/error'
import { hybridSearch } from '../src/hybridSearch'
import { inkReadDeps, readInk, resetInkRead, syncInkText } from '../src/inkRead'
import { inkHash, inkPageTexts, inkTextFile, noteWithInk, readings } from '../src/inkText'
import { createSemanticChannel } from '../src/memoryEmbed'
import { rankCandidates, searchVault, updateSearchIndex } from '../src/search'
import { packSources } from '../src/sourcePack'
import { setTranscribeEngines } from '../src/transcribe'
import { configureVaultEmbed, vaultSemanticSearch, vaultSourceHits } from '../src/vaultEmbed'
import { machineDenyPaths, type DenyEntry } from '../src/visibility'
import { drawingText, inkOf, noteText, readingEngines } from './inkFixture'
import { sweepTempDirs, tempDir } from './tempDirs'

const LITERAL = { caseSensitive: false, wholeWord: false, regex: false }
const settle = inkReadDeps.settleMs
let vault: string
const put = (rel: string, text: string) => writeFileSync(join(vault, rel), text)
const find = (q: string) => searchVault(vault, q, LITERAL, { snippetLimit: 5 })

beforeEach(() => {
    vault = tempDir('ink-')
    inkReadDeps.settleMs = 5
})
afterEach(() => {
    setTranscribeEngines(null)
    resetInkRead()
    configureVaultEmbed()
    inkReadDeps.settleMs = settle
})
afterAll(sweepTempDirs)

test('a picture holds only pen ink, cut between lines when it is tall', () => {
    expect(inkToPngs([inkOf(100, 'hl')])).toEqual([])
    const column = Array.from({ length: 30 }, (_, i) => inkOf(100, 'pen', i * 100))
    const bands = inkBands(column)
    expect(bands.length).toBe(3)
    expect(bands.flatMap(b => b.strokes).length).toBe(30)
})

test('ink is known by its shape: colour does not change it, a new stroke does', () => {
    const s = inkOf(100)
    expect(inkHash([{ ...s, c: '#ff0000' }])).toBe(inkHash([s]))
    expect(inkHash([s, inkOf(200, 'hl')])).toBe(inkHash([s]))
    expect(inkHash([s, inkOf(200)])).not.toBe(inkHash([s]))
    expect(inkHash([inkOf(100, 'hl')])).toBeNull()
})

test('a word drawn in a note is found on its line, and the stored strokes are not', async () => {
    const asked = readingEngines()
    put('n.md', noteText('# Trip\n\nplans\n\nafter words', 3, inkOf(100)))
    const raw = readFileSync(join(vault, 'n.md'), 'utf8')
    const line = raw.split('\n').findIndex(l => l.startsWith('```draw')) + 2
    const payload = raw.split('\n')[line - 1]!
    expect(await find('zebra')).toEqual([])
    await syncInkText(vault)
    expect(asked).toEqual({ onDevice: 1, ai: 0 })
    expect(await find('zebra')).toEqual([
        { path: 'n.md', matchCount: 1, snippets: [{ line, before: '', match: 'zebra', after: '', ink: true }] },
    ])
    const [typed] = await find('after words')
    expect(typed!.snippets[0]!.line).toBe(raw.split('\n').indexOf('after words') + 1)
    expect(typed!.snippets[0]!.ink).toBeUndefined()
    expect(await find(payload.slice(0, 12))).toEqual([])
    expect(readFileSync(join(vault, 'n.md'), 'utf8')).toBe(raw)
})

test('a word on page 3 of a drawing, and one on page 2 of a PDF, are found with their page', async () => {
    readingEngines()
    put('d.draw', drawingText([], [inkOf(400)], [inkOf(200)]))
    put('p.pdf', '%PDF-')
    put('p.pdf.draw', drawingText([], [inkOf(300)]))
    put('gone.pdf.draw', drawingText([inkOf(300)]))
    await syncInkText(vault)
    expect((await find('walrus'))[0]).toMatchObject({ path: 'd.draw', snippets: [{ page: 3, ink: true }] })
    expect((await find('pelican')).map(r => [r.path, r.snippets[0]!.page])).toEqual([['p.pdf', 2]])
    expect(await inkPageTexts(vault, 'd.draw')).toEqual(['', '', 'walrus crossing'])
})

test('a PDF found by its ink and by its companion is one result, and hiding any part hides it', async () => {
    readingEngines()
    put('p.pdf', '%PDF-')
    put('p.pdf.md', 'a pelican in print')
    put('p.pdf.draw', drawingText([inkOf(300)]))
    await syncInkText(vault)
    const [hit, ...rest] = await find('pelican')
    expect(rest).toEqual([])
    expect(hit).toMatchObject({ path: 'p.pdf', matchCount: 2 })
    expect((await searchVault(vault, 'pelican', LITERAL, { path: 'p.pdf' }))[0]!.matchCount).toBe(2)
    const deny = (rel: string): DenyEntry[] => [{ rel, abs: join(vault, rel) }]
    const search = (d: DenyEntry[]) => hybridSearch(vault, 'pelican', { limit: 5, deny: d, channel: 'chat', keywordOnly: 'test' })
    expect((await search([])).hits).toMatchObject([{ path: 'p.pdf', kind: 'pdf' }])
    for (const part of ['p.pdf', 'p.pdf.md', 'p.pdf.draw']) expect((await search(deny(part))).hits).toEqual([])
})

test('changed ink is read again, and its old words are gone from search', async () => {
    const asked = readingEngines()
    put('d.draw', drawingText([inkOf(100)]))
    await syncInkText(vault)
    expect((await find('zebra')).length).toBe(1)
    put('d.draw', drawingText([inkOf(300)]))
    await updateSearchIndex(vault, ['d.draw'])
    expect(await find('zebra')).toEqual([])
    await syncInkText(vault, ['d.draw'])
    expect((await find('pelican')).length).toBe(1)
    await syncInkText(vault, ['d.draw'])
    expect(asked.onDevice).toBe(2)
    rmSync(join(vault, 'd.draw'))
    await updateSearchIndex(vault, ['d.draw'])
    expect(await find('pelican')).toEqual([])
})

test('ink keeps its reading when its file is renamed; a whole pass drops the readings of ink that is gone', async () => {
    const asked = readingEngines()
    put('a.draw', drawingText([inkOf(100)], [inkOf(300)]))
    await syncInkText(vault)
    renameSync(join(vault, 'a.draw'), join(vault, 'b.draw'))
    await syncInkText(vault, ['a.draw', 'b.draw'])
    expect(asked.onDevice).toBe(2)
    put('b.draw', drawingText([inkOf(100)]))
    await syncInkText(vault)
    expect([...(await readings(vault)).keys()]).toEqual([inkHash([inkOf(100)])!])
})

test('nothing is read in the background with transcription.auto off, and ai never is', async () => {
    const asked = readingEngines({ confidence: 0.1 })
    put('d.draw', drawingText([inkOf(100)]))
    put('.settings', 'transcription:\n  auto: false\n  engine: ai\n')
    await syncInkText(vault)
    expect(asked).toEqual({ onDevice: 0, ai: 0 })
    put('.settings', 'transcription:\n  engine: ai\n')
    await syncInkText(vault)
    expect(asked).toEqual({ onDevice: 1, ai: 0 })
})

test('a machine with no recogniser is asked once', async () => {
    const asked = readingEngines({ absent: () => new AppError('VISION_UNAVAILABLE', 'none here', 503) })
    put('a.draw', drawingText([inkOf(100)], [inkOf(200)]))
    put('b.draw', drawingText([inkOf(300)]))
    await syncInkText(vault)
    await syncInkText(vault)
    expect(asked).toEqual({ onDevice: 1, ai: 0 })
})

test('asked for one file: poorly read ink goes to ai, a good reading is kept, a named engine reads again', async () => {
    const poor = readingEngines({ confidence: 0.2, ai: 'by ai' })
    put('d.draw', drawingText([], [inkOf(100)]))
    expect(await readInk(vault, 'd.draw')).toEqual([{ page: 2, text: 'by ai', engine: 'ai' }])
    expect(poor).toEqual({ onDevice: 1, ai: 1 })
    expect((await readInk(vault, 'd.draw'))[0]!.text).toBe('by ai')
    await syncInkText(vault)
    expect(poor).toEqual({ onDevice: 1, ai: 1 })
    expect(await readInk(vault, 'd.draw', { engine: 'on-device' })).toMatchObject([{ text: 'zebra', engine: 'on-device' }])
})

test('ink hidden from ai is not sent to it, whichever file hides it', async () => {
    const { refuseHiddenPage } = await import('../src/aiTranscribe')
    put('p.pdf', '%PDF-')
    put('p.pdf.md', '---\nvisibility: hidden\n---\n')
    await expect(refuseHiddenPage(vault, 'p.pdf')).rejects.toThrow('hidden from ai')
})

test('a store line a killed process left torn is passed over, and agents are kept out of the store', async () => {
    readingEngines()
    put('d.draw', drawingText([inkOf(100)]))
    await syncInkText(vault)
    appendFileSync(inkTextFile(vault), '{"v":1,"hash":"ab')
    expect((await readings(vault)).size).toBe(1)
    expect(existsSync(inkTextFile(vault))).toBe(true)
    expect(machineDenyPaths().some(p => inkTextFile(vault).startsWith(p))).toBe(true)
})

test('a draw fence that holds no ink keeps its words', async () => {
    const text = 'x\n\n```draw\nnot strokes at all!\n```\n'
    expect((await noteWithInk(vault, text)).text).toBe(text)
})

test('the ai search and `ask` are given ink as words', async () => {
    readingEngines()
    put('n.md', noteText('plans', 1, inkOf(100)))
    put('d.draw', drawingText([], [inkOf(200)]))
    await syncInkText(vault)
    expect((await rankCandidates(vault, 'walrus'))[0]).toMatchObject({ path: 'd.draw', body: '\nwalrus crossing' })
    const docs = await gatherAskDocs({
        vault,
        question: 'q',
        now: new Date(),
        memoryDir: null,
        channel: 'chat',
        hits: ['n.md', 'd.draw'],
        allowed: () => true,
    })
    expect(docs.map(d => d.path)).toEqual(['n.md', 'd.draw'])
    expect(docs[0]!.text).toContain('```draw\nzebra\n```')
    expect(docs[1]!.text).toBe('\nwalrus crossing')
    const none = await gatherAskDocs({ vault, question: 'q', now: new Date(), memoryDir: null, channel: 'chat', hits: ['d.draw'], allowed: p => p !== 'd.draw' })
    expect(none).toEqual([])
})

test('meaning search holds ink: a drawing by its page, a PDF page, an image and a note', async () => {
    readingEngines()
    put('.settings', 'embeddings:\n  enabled: true\n')
    put('d.draw', drawingText([inkOf(300)], [inkOf(200)]))
    put('i.png', 'x')
    put('i.png.draw', drawingText([inkOf(200)]))
    put('n.md', noteText('plans', 1, inkOf(200)))
    const texts: string[] = []
    const channel = createSemanticChannel({
        vectorsDir: tempDir('rc-'),
        makeEmbedder: () => ({
            loaded: () => true,
            dispose() {},
            embed: async t => (texts.push(...t), t.map(s => Float32Array.from(s.includes('walrus') ? [1, 0] : [0, 1]))),
        }),
    })
    configureVaultEmbed({ channel, vectorsDir: tempDir('vv-'), syncDebounceMs: 5, storeDebounceMs: 5 })
    await syncInkText(vault)
    const hits = await vaultSemanticSearch(vault, 'walrus', { build: true, k: 3 })
    if (!Array.isArray(hits)) throw new Error(hits.message)
    expect(hits.map(h => [h.path, h.kind, h.page]).sort()).toEqual([
        ['d.draw', 'drawing', 2],
        ['i.png', 'image', undefined],
        ['n.md', undefined, undefined],
    ])
    expect(texts.some(t => t.includes('eJ'))).toBe(false)
    const denied = await vaultSemanticSearch(vault, 'walrus', { deny: [{ rel: 'i.png.draw', abs: join(vault, 'i.png.draw') }] })
    expect(Array.isArray(denied) && denied.map(h => h.path)).not.toContain('i.png')
    const found = await vaultSourceHits(vault, { vec: Float32Array.from([1, 0]), k: 5, channel: 'chat' })
    const text = packSources(found.filter(h => h.kind === 'drawing'), 'prompt', 4000, vault).text!
    expect(text).toContain('(drawing, page 2)')
    expect(text).toContain('bismuth ink "d.draw"')
})

test('ink read by a command of its own is found by the next search of a running app', async () => {
    readingEngines({ ai: 'heron' })
    put('d.draw', drawingText([inkOf(100)]))
    put('n.md', noteText('one\n', 1, inkOf(300)))
    expect(await find('zebra')).toEqual([])
    await readInk(vault, 'd.draw')
    await readInk(vault, 'n.md')
    expect((await find('zebra')).map(r => r.path)).toEqual(['d.draw'])
    expect((await find('pelican')).map(r => r.path)).toEqual(['n.md'])
    await readInk(vault, 'd.draw', { engine: 'ai' })
    expect((await find('heron')).map(r => r.path)).toEqual(['d.draw'])
    expect(await find('zebra')).toEqual([])
})
