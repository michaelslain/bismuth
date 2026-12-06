import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import {
    aiOnRenderedPages,
    registerAiTranscriber,
    transcribe,
    transcribeMathPages,
    transcriptLines,
    setTranscribeEngines,
    type AiPageDeps,
} from '../src/transcribe'
import { sampleEpub } from './epubFixture'
import { tempDir } from './tempDirs'

const target = { provider: 'auto' }

function deps(over: Partial<AiPageDeps> = {}) {
    const sent: { page: number; path: string }[][] = []
    const d: AiPageDeps = {
        renderPages: async (_abs, dir) => [{ page: 1, path: `${dir}/p1.png` }],
        aiTranscribe: async images => {
            sent.push(images)
            return images.map(i => ({ page: i.page, text: 'x' }))
        },
        ...over,
    }
    return { d, sent }
}

test('an image page reaches ai as the rendered path, not the original file', async () => {
    const { d, sent } = deps()
    await aiOnRenderedPages('/v/pages/a.heic', 'image', undefined, target, d)
    expect(sent).toHaveLength(1)
    expect(sent[0][0].path).toMatch(/bismuth-pages-.*\/p1\.png$/)
})

test('a heic with no helper fails instead of sending the raw file', async () => {
    const { d, sent } = deps({
        renderPages: async () => {
            throw new Error('no helper')
        },
    })
    await expect(aiOnRenderedPages('/v/pages/a.heic', 'image', undefined, target, d)).rejects.toThrow('no helper')
    expect(sent).toHaveLength(0)
})

test('a png with no helper falls back to the file itself', async () => {
    const { d, sent } = deps({
        renderPages: async () => {
            throw new Error('no helper')
        },
    })
    await aiOnRenderedPages('/v/pages/a.png', 'image', undefined, target, d)
    expect(sent[0]).toEqual([{ page: 1, path: '/v/pages/a.png' }])
})

test('a pdf with no helper fails and only a pdf passes its page list to the renderer', async () => {
    const seen: (number[] | undefined)[] = []
    const { d } = deps({
        renderPages: async (_a, dir, o) => {
            seen.push(o?.pages)
            return [{ page: 3, path: `${dir}/p3.png` }]
        },
    })
    await aiOnRenderedPages('/v/b.pdf', 'pdf', [3], target, d)
    await aiOnRenderedPages('/v/a.png', 'image', [3], target, d)
    expect(seen).toEqual([[3], undefined])
    const failing = deps({
        renderPages: async () => {
            throw new Error('no helper')
        },
    })
    await expect(aiOnRenderedPages('/v/b.pdf', 'pdf', undefined, target, failing.d)).rejects.toThrow('no helper')
})

test('engine ai with no transcriber registered answers AI_UNAVAILABLE 503', async () => {
    setTranscribeEngines(null)
    // The CLI registers the real one at import; a test file loaded beside it must not run a turn.
    registerAiTranscriber(undefined)
    const root = tempDir('bismuth-noai-')
    writeFileSync(join(root, 'a.png'), 'x')
    await expect(transcribe(root, { file: 'a.png', engine: 'ai' })).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
        statusCode: 503,
    })
})

function epubVault(): string {
    const root = tempDir('bismuth-epub-')
    writeFileSync(join(root, 'book.epub'), sampleEpub())
    return root
}

test('an epub writes one Page section per chapter with transcribed: epub, whatever engine was asked', async () => {
    setTranscribeEngines(null)
    registerAiTranscriber(undefined)
    const root = epubVault()
    const r = await transcribe(root, { file: 'book.epub', engine: 'ai' })
    expect(r.engine).toBe('epub')
    expect(r.pages.map(p => p.page)).toEqual([1, 2])
    const md = readFileSync(join(root, 'book.epub.md'), 'utf8')
    expect(md).toContain('transcribed: epub')
    expect(md).toContain('### Page 1')
    expect(md).toContain('Alpha beta gamma delta.')
    expect(md).toContain('### Page 2')
    expect(md).toContain('![pic](epub:OEBPS/images/x.png)')
})

test('an epub run limited to pages keeps the other chapters, and onlyMissing skips a filled one', async () => {
    const root = epubVault()
    await transcribe(root, { file: 'book.epub' })
    const r = await transcribe(root, { file: 'book.epub', pages: [2] })
    expect(r.pages.map(p => p.page)).toEqual([2])
    expect(readFileSync(join(root, 'book.epub.md'), 'utf8')).toContain('### Page 1')
    const again = await transcribe(root, { file: 'book.epub', onlyMissing: true })
    expect(again.skipped).toBe(true)
})

test('an epub onlyMissing fills the empty chapters and leaves a chapter with text byte-identical', async () => {
    const root = epubVault()
    const stored =
        '---\ntranscribed: epub\n---\n<!-- bismuth:transcript:start -->\n### Page 1\n\nAlpha ==beta== gamma delta.\n\n### Page 2\n\n\n<!-- bismuth:transcript:end -->\n'
    writeFileSync(join(root, 'book.epub.md'), stored)
    const r = await transcribe(root, { file: 'book.epub', onlyMissing: true })
    expect(r.skipped).toBeUndefined()
    expect(r.pages.map(p => p.page)).toEqual([2])
    const md = readFileSync(join(root, 'book.epub.md'), 'utf8')
    expect(md).toContain('Alpha ==beta== gamma delta.')
    expect(md).toContain('Epsilon zeta eta.')
    const again = await transcribe(root, { file: 'book.epub', onlyMissing: true })
    expect(again.skipped).toBe(true)
})

test('an epub is not a file for line boxes or math re-reads', async () => {
    const root = epubVault()
    await expect(transcriptLines(root, { file: 'book.epub' })).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })
    await expect(transcribeMathPages(root, { file: 'book.epub' }, [1], {})).rejects.toMatchObject({
        code: 'UNSUPPORTED_FILE',
    })
})

test('a file that is not an image, pdf or epub is unsupported', async () => {
    const root = tempDir('bismuth-zip-')
    writeFileSync(join(root, 'a.zip'), 'x')
    await expect(transcribe(root, { file: 'a.zip' })).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })
})
