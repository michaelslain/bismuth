import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gatherAskDocs } from '../src/askVault'
import { insertDrawBlock } from '../src/drawing/drawBlocks'
import { joinInkPieces } from '../src/drawing/inkPieces'
import { inkBands, inkToPngs } from '../src/drawing/inkRaster'
import { AppError } from '../src/error'
import { hybridSearch } from '../src/hybridSearch'
import { followInkSetting, inkReadDeps, readInk, resetInkRead, syncInkText } from '../src/inkRead'
import { inkHash, inkPageTexts, inkTextFile, noteWithInk, pruneReadings, readings, storeReading } from '../src/inkText'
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

test('ink keeps its reading when its file is renamed; a whole pass drops the old readings of ink that is gone', async () => {
    const asked = readingEngines()
    put('a.draw', drawingText([inkOf(100)], [inkOf(300)]))
    await syncInkText(vault)
    renameSync(join(vault, 'a.draw'), join(vault, 'b.draw'))
    await syncInkText(vault, ['a.draw', 'b.draw'])
    expect(asked.onDevice).toBe(2)
    put('b.draw', drawingText([inkOf(100)]))
    await syncInkText(vault)
    // a file back from the trash has its text again
    expect((await readings(vault)).size).toBe(2)
    const month = Date.now() + 31 * 24 * 60 * 60 * 1000
    const [b, gone] = [inkHash([inkOf(100)])!, [...(await readings(vault)).keys()].find(h => h !== inkHash([inkOf(100)]))!]
    // back in a file, its days start over
    await pruneReadings(vault, new Set([b, gone]), month)
    await pruneReadings(vault, new Set([b]), month)
    expect((await readings(vault)).size).toBe(2)
    await pruneReadings(vault, new Set([b]), 2 * month - Date.now())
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

test('words between the ink and its closing line stay words', async () => {
    const drawn = insertDrawBlock('x\n', 1, [inkOf(100)]).split('\n')
    const { text } = await noteWithInk(vault, [...drawn.slice(0, 3), 'some words', ...drawn.slice(3)].join('\n'))
    expect(text).toBe('x\n```draw\n\nsome words\n```\n')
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

/** `strokes`, drawn beside three paragraphs whose tops are 50 apart, as the app stores them. */
function cutNote(): string {
    // two strokes cut at 45, one of them again at 95, and a word that no cut touches
    const piece = (...pts: number[]) => ({ t: 'pen' as const, c: 'fg', w: 2, pts })
    let text = 'one\n\ntwo\n\nthree\n\nfour\n'
    text = noteText(text, 7, piece(400, 5, 200, 420, 9, 200))
    text = noteText(text, 5, piece(120, -5, 190, 150, 30, 255))
    text = noteText(text, 3, piece(100, -5, 180, 120, 45, 190), piece(60, -5, 170, 70, 45, 175))
    return noteText(text, 1, piece(40, 10, 255, 100, 45, 180), piece(50, 0, 255, 60, 45, 170))
}

test('writing cut between paragraphs is put together again, and other ink stays on its own', async () => {
    const { scanNoteInk } = await import('../src/drawing/noteInk')
    const text = cutNote()
    const joined = joinInkPieces(scanNoteInk(text))
    expect(joined.map(j => j.blocks.length)).toEqual([3, 1])
    // each piece starts where the one before it ended
    expect(joined[0]!.strokes.map(s => [s.pts[1], s.pts.at(-2)])).toEqual([[10, 45], [0, 45], [45, 95], [45, 95], [95, 130]])
})

const penOf = (...pts: number[]) => ({ t: 'pen' as const, c: 'fg', w: 2, pts })
const fencesJoined = async (text: string) => {
    const { scanNoteInk } = await import('../src/drawing/noteInk')
    return joinInkPieces(scanNoteInk(text)).map(j => j.blocks.map(b => b.fromLine))
}

test('writing stays joined when the paragraph above grew and has ink lower than the cut', async () => {
    const [cutY, word] = [45, [penOf(100, 10, 200, 105, 45, 190), penOf(130, 10, 200, 135, 45, 180)]]
    const text = noteText('one\nmore\n\ntwo\n', 4, penOf(105, cutY - 60, 190, 110, 20, 200), penOf(135, cutY - 60, 180, 140, 20, 200))
    expect(await fencesJoined(noteText(text, 2, ...word, penOf(300, 50, 200, 330, 69, 200)))).toEqual([[3, 8]])
})

test('a line down the margin leaves the remarks beside each paragraph apart', async () => {
    let text = noteText('one\n\ntwo\n\nthree\n', 5, penOf(20, -15, 200, 20, 30, 200), penOf(300, 10, 200, 340, 30, 200))
    text = noteText(text, 3, penOf(20, -15, 200, 20, 45, 200))
    text = noteText(text, 1, penOf(20, 5, 200, 20, 45, 200), penOf(300, 10, 200, 340, 30, 200))
    expect((await fencesJoined(text)).length).toBe(3)
})

test('a drawing of its own between two paragraphs does not part the writing beside them', async () => {
    let text = noteText('one\n\ntwo\n', 3, penOf(105, -15, 190, 110, 20, 200))
    text = insertDrawBlock(text, 2, [penOf(5, 5, 200, 50, 9, 200)], true)
    const joined = await fencesJoined(noteText(text, 1, penOf(100, 10, 200, 105, 45, 190)))
    expect(joined.map(j => j.length)).toEqual([2, 1])
})

test('writing that runs off the last paragraph is joined to its rest in the space below', async () => {
    const text = insertDrawBlock('one\n\ntwo\n', 3, [penOf(105, 0, 190, 110, 20, 200)], true)
    expect((await fencesJoined(noteText(text, 3, penOf(100, 10, 200, 105, 45, 190)))).length).toBe(1)
})

test('two remarks whose strokes start at the same place are not one', async () => {
    // a mouse gives every stroke the same first pressure
    const text = noteText('one\n\ntwo\n', 3, penOf(105, -5, 0, 110, 20, 255))
    expect((await fencesJoined(noteText(text, 1, penOf(105, 10, 0, 120, 30, 255)))).length).toBe(2)
})

test('writing cut between paragraphs is read once and found once, on the first of its fences', async () => {
    const asked = readingEngines()
    setTranscribeEngines({ onDevice: async () => (asked.onDevice++, [{ page: 1, text: `kettle ${asked.onDevice}`, confidence: 1 }]) })
    put('n.md', cutNote())
    await syncInkText(vault)
    expect(asked.onDevice).toBe(2)
    const [hit] = await find('kettle')
    expect(hit!.snippets.map(s => s.line)).toEqual([3, 18])
})

/** The on-device engine, asking `on` before it answers. */
function slowEngine(on: (n: number) => void | Promise<void>, ai = 'by ai') {
    let n = 0
    setTranscribeEngines({
        onDevice: async () => {
            await on(++n)
            return [{ page: 1, text: `word${n}`, confidence: 0.9 }]
        },
        ai: async () => [{ page: 1, text: ai }],
    })
    return () => n
}

test('a background reading does not replace the one ai made meanwhile', async () => {
    put('d.draw', drawingText([inkOf(100)]))
    slowEngine(async () => void (await storeReading(vault, inkHash([inkOf(100)])!, { text: 'by ai', engine: 'ai' })))
    await syncInkText(vault)
    expect((await readings(vault)).get(inkHash([inkOf(100)])!)!.text).toBe('by ai')
})

test('ink read again as nothing leaves search', async () => {
    readingEngines({ ai: '' })
    put('d.draw', drawingText([inkOf(100)]))
    await syncInkText(vault)
    expect((await find('zebra')).length).toBe(1)
    await readInk(vault, 'd.draw', { engine: 'ai' })
    expect(await find('zebra')).toEqual([])
})

test('ink the background read badly goes to ai when asked for, unless the vault keeps pages on this computer', async () => {
    const asked = readingEngines({ confidence: 0.1, ai: 'by ai' })
    put('d.draw', drawingText([inkOf(100)]))
    await syncInkText(vault)
    put('.settings', 'transcription:\n  engine: marker\n')
    expect(await readInk(vault, 'd.draw')).toEqual([{ page: 1, text: 'zebra', engine: 'on-device', confidence: 0.1 }])
    put('.settings', 'transcription:\n  engine: ai\n')
    expect(await readInk(vault, 'd.draw')).toEqual([{ page: 1, text: 'by ai', engine: 'ai' }])
    expect(asked).toEqual({ onDevice: 1, ai: 1 })
})

test('a page that cannot be read does not stop the ones after it', async () => {
    put('d.draw', drawingText([inkOf(100)], [inkOf(200)], [inkOf(300)]))
    slowEngine(n => {
        if (n === 2) throw new Error('unreadable')
    })
    await syncInkText(vault)
    expect(await inkPageTexts(vault, 'd.draw')).toEqual(['word1', '', 'word3'])
})

test('searches made at once after a new reading all have it', async () => {
    readingEngines()
    put('d.draw', drawingText([inkOf(100)]))
    expect(await find('zebra')).toEqual([])
    await readInk(vault, 'd.draw')
    const found = await Promise.all(['zebr', 'zebra', 'ebra'].map(find))
    expect(found.map(f => f.length)).toEqual([1, 1, 1])
})

test('ink is read while other files keep being saved', async () => {
    const asked = readingEngines()
    inkReadDeps.settleMs = 30
    put('d.draw', drawingText([inkOf(100)]))
    const done = syncInkText(vault, ['d.draw'])
    const saves = setInterval(() => void syncInkText(vault, ['other.md']), 10)
    await Bun.sleep(600)
    clearInterval(saves)
    expect(asked.onDevice).toBe(1)
    await done
})

test('transcription.auto stops a pass where it is, and on again it goes on', async () => {
    put('d.draw', drawingText([inkOf(100)], [inkOf(200)], [inkOf(300)]))
    const read = slowEngine(() => put('.settings', 'transcription:\n  auto: false\n'))
    await syncInkText(vault)
    expect(read()).toBe(1)
    await followInkSetting(vault)
    expect(read()).toBe(1)
    const asked = readingEngines()
    put('.settings', '')
    await followInkSetting(vault)
    expect(asked.onDevice).toBe(2)
})

test('pictures of ink wait where agents are kept out, and leave nothing', async () => {
    let seen = ''
    setTranscribeEngines({ onDevice: async abs => ((seen = abs), [{ page: 1, text: 'x', confidence: 1 }]) })
    put('d.draw', drawingText([inkOf(100)]))
    await syncInkText(vault)
    expect(machineDenyPaths().some(p => seen.startsWith(p + '/'))).toBe(true)
    expect(existsSync(seen)).toBe(false)
})

test('recall gives no command for a drawing whose name a shell would act on', () => {
    const hit = { kind: 'drawing' as const, id: 'plan $(touch x).draw', score: 1, excerpt: 'desks', page: 1 }
    const text = packSources([hit] as Parameters<typeof packSources>[0], 'prompt', 4000, vault).text!
    expect(text).toContain('plan $(touch x).draw')
    expect(text).not.toContain('bismuth ink')
})

test('two files with the same ink are both found', async () => {
    readingEngines()
    put('a.draw', drawingText([inkOf(100)]))
    put('b.draw', drawingText([inkOf(100)]))
    expect(await find('zebra')).toEqual([])
    await syncInkText(vault)
    expect((await find('zebra')).length).toBe(2)
})

test('ai text outlasts a second trip through the trash, and a drawing whose PDF is missing', async () => {
    readingEngines({ ai: 'by ai' })
    const { hash, text } = { hash: inkHash([inkOf(100)])!, text: drawingText([inkOf(100)]) }
    const day = 24 * 60 * 60 * 1000
    put('d.draw', text)
    await readInk(vault, 'd.draw', { engine: 'ai' })
    await pruneReadings(vault, new Set(), Date.now() - 35 * day)
    await syncInkText(vault, ['d.draw'])
    expect((await readings(vault)).get(hash)).toEqual({ text: 'by ai', engine: 'ai' })
    renameSync(join(vault, 'd.draw'), join(vault, 'x.pdf.draw'))
    await syncInkText(vault)
    expect((await readings(vault)).get(hash)).toEqual({ text: 'by ai', engine: 'ai' })
})

test('a copy of read ink is found though reading was turned off before its turn', async () => {
    put('a.draw', drawingText([inkOf(100)]))
    put('b.draw', drawingText([inkOf(200)]))
    put('c.draw', drawingText([inkOf(100)]))
    expect(await find('word1')).toEqual([])
    const read = slowEngine(() => put('.settings', 'transcription:\n  auto: false\n'))
    await syncInkText(vault)
    expect(read()).toBe(1)
    expect((await find('word1')).map(r => r.path).sort()).toEqual(['a.draw', 'c.draw'])
})

test('a copy made while a whole pass reads, and one whose own reading failed, are found', async () => {
    put('a.draw', drawingText([inkOf(100)]))
    put('b.draw', drawingText([inkOf(100)]))
    expect(await find('word2')).toEqual([])
    slowEngine(async n => {
        if (n === 1) throw new Error('busy')
        put('c.draw', drawingText([inkOf(100)]))
        await updateSearchIndex(vault, ['c.draw'])
        void syncInkText(vault, ['c.draw'])
    })
    await syncInkText(vault)
    await syncInkText(vault, ['c.draw'])
    expect((await find('word2')).map(r => r.path).sort()).toEqual(['a.draw', 'b.draw', 'c.draw'])
})

test('a copy the pass did not cover is found once the ink is read', async () => {
    put('c.draw', drawingText([inkOf(100)]))
    expect(await find('zebra')).toEqual([])
    put('d.draw', drawingText([inkOf(100)]))
    readingEngines()
    await syncInkText(vault, ['d.draw'])
    expect((await find('zebra')).length).toBe(2)
})
