import { expect, test } from 'bun:test'
import { existsSync, writeFileSync } from 'node:fs'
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
import { PDFDocument } from 'pdf-lib'
import { withCompanion } from '../src/transcript'
import { sampleEpub } from './epubFixture'
import { tempDir } from './tempDirs'

const target = { vault: '/v', provider: 'auto' }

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

async function pdfVault(pages: number, stored: string): Promise<string> {
    const root = tempDir('bismuth-missing-')
    const doc = await PDFDocument.create()
    for (let i = 0; i < pages; i++) doc.addPage([100, 100])
    writeFileSync(join(root, 'a.pdf'), await doc.save())
    writeFileSync(join(root, 'a.pdf.md'), stored)
    return root
}

const block = (...texts: string[]) =>
    `---\ntranscribed: ai\n---\n<!-- bismuth:transcript:start -->\n${texts.map((t, i) => `### Page ${i + 1}\n\n${t}\n`).join('\n')}<!-- bismuth:transcript:end -->\n`

test('onlyMissing on a partly read pdf reads the pages with no text, without onPage too', async () => {
    const root = await pdfVault(3, block('typed ==by hand=='))
    const asked: (number[] | undefined)[] = []
    setTranscribeEngines({
        ai: async (_a, _k, pages) => {
            asked.push(pages)
            return pages!.map(page => ({ page, text: `read ${page}` }))
        },
    })
    const r = await transcribe(root, { file: 'a.pdf', engine: 'ai', onlyMissing: true })
    expect(asked).toEqual([[2, 3]])
    expect(r.pages.map(p => p.page)).toEqual([2, 3])
    const md = readFileSync(join(root, 'a.pdf.md'), 'utf8')
    expect(md).toContain('typed ==by hand==')
    expect(md).toContain('read 3')
    expect((await transcribe(root, { file: 'a.pdf', engine: 'ai', onlyMissing: true })).skipped).toBe(true)
    expect(asked).toHaveLength(1)
    setTranscribeEngines(null)
})

test('a paged marker run with onlyMissing hands marker only the missing pages', async () => {
    const root = await pdfVault(3, block('one'))
    const asked: (number[] | undefined)[] = []
    setTranscribeEngines({
        marker: async (_a, _k, pages) => {
            asked.push(pages)
            return (pages ?? [1, 2, 3]).map(page => ({ page, text: `read ${page}` }))
        },
    })
    await transcribe(root, { file: 'a.pdf', engine: 'marker', onlyMissing: true }, { onPage: () => {} })
    expect(asked).toEqual([[2, 3]])
    setTranscribeEngines(null)
})

test('an epub run of some chapters waits for an edit of the companion and keeps it', async () => {
    const root = epubVault()
    await transcribe(root, { file: 'book.epub' })
    const path = join(root, 'book.epub.md')
    writeFileSync(path, readFileSync(path, 'utf8').replace('Epsilon zeta eta.', 'stale chapter two'))
    let run: Promise<unknown> | undefined
    await withCompanion('book.epub.md', async () => {
        const seen = readFileSync(path, 'utf8')
        run = transcribe(root, { file: 'book.epub', pages: [2] })
        await new Promise(r => setTimeout(r, 100))
        writeFileSync(path, seen.replace('Alpha beta', 'typed by hand'))
    })
    await run
    const md = readFileSync(path, 'utf8')
    expect(md).toContain('typed by hand')
    expect(md).toContain('Epsilon zeta eta.')
})

test('a companion whose frontmatter does not parse is refused before any page is read', async () => {
    const root = await pdfVault(2, '')
    const md = '---\ntitle: a: b\n---\nmine\n'
    writeFileSync(join(root, 'a.pdf.md'), md)
    const asked: unknown[] = []
    setTranscribeEngines({
        ai: async (_a, _k, pages) => {
            asked.push(pages)
            return [{ page: 1, text: 'read' }]
        },
    })
    for (const run of [
        () => transcribe(root, { file: 'a.pdf', engine: 'ai' }),
        () => transcribe(root, { file: 'a.pdf', engine: 'ai' }, { onPage: () => {} }),
        () => transcribeMathPages(root, { file: 'a.pdf' }, [1], {}, true),
    ])
        await expect(run()).rejects.toThrow(/^a\.pdf\.md: the frontmatter has an error on line 2/)
    expect(asked).toEqual([])
    expect(readFileSync(join(root, 'a.pdf.md'), 'utf8')).toBe(md)
    setTranscribeEngines(null)
})

test('the ai engine never gets a page of a file hidden from ai; the on-device text stays', async () => {
    const { registerAiTranscriber, setTranscribeEngines, transcribe } = await import('../src/transcribe')
    const { makeVault } = await import('./helpers')
    const vault = makeVault({ 'secret.png': 'png', '.settings': 'folderVisibility:\n  Box: hidden\n', 'Box/in.png': 'png', 'open.png': 'png' })
    writeFileSync(join(vault, 'secret.png.md'), '---\nvisibility: hidden\n---\n')
    const sent: string[] = []
    registerAiTranscriber(() => import('../src/aiTranscribe'))
    setTranscribeEngines({
        onDevice: async () => [{ page: 1, text: 'faint', confidence: 0.01 }],
        ai: async abs => {
            sent.push(abs.slice(vault.length + 1))
            return [{ page: 1, text: 'read by ai' }]
        },
    })
    try {
        for (const file of ['secret.png', 'Box/in.png']) {
            await expect(transcribe(vault, { file, engine: 'ai' })).rejects.toMatchObject({ statusCode: 403 })
            const auto = await transcribe(vault, { file, engine: 'auto', math: 'careful' })
            expect(auto).toMatchObject({ engine: 'on-device' })
        }
        expect(sent).toEqual([])
        await transcribe(vault, { file: 'open.png', engine: 'ai' })
        expect(sent).toEqual(['open.png'])
    } finally {
        setTranscribeEngines(null)
        registerAiTranscriber(undefined)
    }
})

test('an image replaced while it is read keeps the new one\'s note free of the old one\'s text', async () => {
    for (const hooks of [{}, { onPage: () => {} }]) {
        const vault = tempDir('transcribe-replaced-')
        writeFileSync(join(vault, 'a.png'), 'the hidden scan')
        setTranscribeEngines({
            onDevice: async () => {
                await Bun.sleep(30) // the run has looked at the file it began with
                writeFileSync(join(vault, 'a.png'), 'another picture')
                return [{ page: 1, text: 'secret', confidence: 0.9 }]
            },
        })
        try {
            await expect(transcribe(vault, { file: 'a.png', engine: 'on-device' }, hooks)).rejects.toThrow('a.png changed while it was being read')
            expect(existsSync(join(vault, 'a.png.md'))).toBe(false)
        } finally {
            setTranscribeEngines(null)
        }
    }
})

async function watched(eachPage: boolean, pages?: number[]) {
    const vault = tempDir('transcribe-watched-')
    const doc = await PDFDocument.create()
    for (let i = 0; i < 3; i++) doc.addPage([100, 100])
    writeFileSync(join(vault, 'a.pdf'), await doc.save())
    const asked: unknown[] = []
    const said: string[] = []
    const text = ['plain words on a page', 'x = 1\ny = 2\nz > 3', '']
    setTranscribeEngines({
        onDevice: async (_a, _k, pages) => {
            asked.push(['on-device', pages])
            return (pages ?? [1, 2, 3]).map(page => ({ page, text: text[page - 1], confidence: 0.9 }))
        },
        marker: async (_a, _k, pages) => {
            asked.push(['marker', pages])
            return pages!.map(page => ({ page, text: '$x$' }))
        },
        ai: async (_a, _k, pages) => {
            asked.push(['ai', pages])
            return pages!.map(page => ({ page, text: 'inked' }))
        },
    })
    try {
        const r = await transcribe(vault, { file: 'a.pdf', engine: 'auto', math: 'careful', pages }, {
            onRead: p => said.push(`${p.page} ${p.status}`),
            eachPage,
        })
        return { asked, said, chars: r.pages.map(p => p.chars), engine: r.engine }
    } finally {
        setTranscribeEngines(null)
    }
}

test('a run that stores once reports each page as it is read, a page read again only once that is done', async () => {
    const { asked, said, chars, engine } = await watched(true)
    expect(asked).toEqual([['on-device', [1]], ['on-device', [2]], ['on-device', [3]], ['marker', [2]], ['ai', [3]]])
    expect(said).toEqual([
        '1 queued', '2 queued', '3 queued',
        '1 reading', '1 done', '2 reading', '2 queued', '3 reading', '3 queued',
        '2 reading', '2 done', '3 reading', '3 done',
    ])
    expect(await watched(false).then(w => [w.chars, w.engine])).toEqual([chars, engine])
})

test('with nobody watching page by page, the on-device engine reads the whole file in one go', async () => {
    expect((await watched(false)).asked[0]).toEqual(['on-device', undefined])
})

test('a page named twice is read and stored once', async () => {
    const { asked, chars } = await watched(true, [3, 1, 3])
    expect(asked).toEqual([['on-device', [1]], ['on-device', [3]], ['ai', [3]]])
    expect(chars).toHaveLength(2)
})
