// app/src/export/exporters.test.ts
import { test, expect, describe } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unlink } from 'node:fs/promises'
import { renderExport, renderPreview } from './exporters'
import { defaultExportOptions } from './options'
import { THEMES } from '../themes'
import { DOC_FACES, faceCss, facesNamed } from './fontFaceCss'
import type { ExportDeps, ExportOptions } from './types'

// The real Libron (400 normal) file bytes, off disk — via Bun's `with { type: 'file' }` import
// attribute (the SAME mechanism cli/src/docFontCss.ts uses for its headless build; the app's own
// docFontCss.ts instead relies on Vite's `?inline`, a browser-only transform bun test can't run,
// which is why the task 6 embedding test below builds its own docFontCss dep rather than
// importing app/src/export/docFontCss.ts directly).
import libronNormalPath from '../assets/fonts/libron/Libron-Regular.woff2' with { type: 'file' }

const opts = (o: Partial<ExportOptions>): ExportOptions => ({
    ...defaultExportOptions(),
    ...o,
})

const enc = new TextDecoder()

// A base is a `type: base` md file whose view orders name + author; everything else is a
// markdown note. Export detects a base by its frontmatter (not extension), parses the file
// and runs the view (mirroring the live BaseView), so the fixture is a type:base md.
const BASE_MD =
    '---\ntype: base\nview: table\norder:\n  - file.name\n  - author\n---\n'

function deps(over: Partial<ExportDeps> = {}): ExportDeps {
    return {
        // "Reading.md" is the base fixture; any other .md is a plain note.
        read: async (p: string) =>
            p.includes('Reading') ? BASE_MD : '# Title\n\nbody',
        resolveRows: async () => [
            {
                file: { name: 'Dune', path: 'Dune.md' } as any,
                note: { author: 'H' },
                formula: {},
            },
        ],
        htmlToPdf: async (html, _title) =>
            new TextEncoder().encode('PDF:' + html.length),
        htmlToPng: async html => ({
            bytes: new TextEncoder().encode('PNG:' + html.length),
            dataUrl: 'data:image/png;base64,AQI=',
        }),
        drawingToPng: async () => ({
            bytes: new Uint8Array([1, 2]),
            dataUrl: 'data:image/png;base64,AQI=',
        }),
        katexCss: async () => '',
        ...over,
    }
}

describe('renderExport', () => {
    test('note -> html wraps rendered markdown', async () => {
        const r = await renderExport('a/note.md', 'html', deps())
        expect(r.filename).toBe('note.html')
        expect(r.mime).toBe('text/html')
        const text = enc.decode(r.bytes)
        expect(text).toContain('<!doctype html>')
        expect(text).toContain('<h1>Title</h1>')
        expect(r.previewHtml).toBe(text)
    })

    test('note -> html keeps extra blank lines as spacers; md keeps the source', async () => {
        const src = 'one\n\n\n\ntwo'
        const d = deps({ read: async () => src })
        const html = enc.decode(
            (await renderExport('a/note.md', 'html', d)).bytes,
        )
        expect(
            html.split('<div class="bismuth-blank-line"></div>').length - 1,
        ).toBe(2)
        expect(html).toContain('.bismuth-blank-line {')
        const md = await renderExport('a/note.md', 'md', d)
        expect(enc.decode(md.bytes)).toBe(src)
    })

    test('note -> md returns the raw source', async () => {
        const r = await renderExport('a/note.md', 'md', deps())
        expect(r.filename).toBe('note.md')
        expect(r.mime).toBe('text/markdown')
        expect(enc.decode(r.bytes)).toBe('# Title\n\nbody')
    })

    test('note -> pdf runs htmlToPdf on the wrapped html', async () => {
        const r = await renderExport('a/note.md', 'pdf', deps())
        expect(r.filename).toBe('note.pdf')
        expect(r.mime).toBe('application/pdf')
        expect(enc.decode(r.bytes)).toStartWith('PDF:')
        expect(r.previewHtml).toContain('<h1>Title</h1>')
    })

    test('renderExport passes title "note" to htmlToPdf', async () => {
        let capturedTitle = ''
        const d = deps({
            htmlToPdf: async (html, title) => {
                capturedTitle = title
                return new TextEncoder().encode('PDF:' + html.length)
            },
        })
        await renderExport('a/note.md', 'pdf', d)
        expect(capturedTitle).toBe('note')
    })

    test('pdf export applies the chosen body font size (pt); default is 12pt', async () => {
        const def = await renderExport('a/note.md', 'pdf', deps())
        expect(def.previewHtml).toContain('font-size: 12pt')
        const big = await renderExport(
            'a/note.md',
            'pdf',
            deps(),
            'dark',
            opts({ pdfFontSize: 18 }),
        )
        expect(big.previewHtml).toContain('font-size: 18pt')
        expect(big.previewHtml).not.toContain('font-size: 12pt')
    })

    test('html/png exports do NOT force a body font size (font size is PDF-only)', async () => {
        // Narrowed to the PDF-only conditional rule (pt units) — the stylesheet legitimately
        // carries other unconditional font-size rules (.fmatter, .pagefoot) unrelated to
        // pdfFontSize, so a blanket "no font-size anywhere" assertion tests the wrong thing.
        const html = await renderExport(
            'a/note.md',
            'html',
            deps(),
            'dark',
            opts({ pdfFontSize: 18 }),
        )
        expect(html.previewHtml).not.toMatch(/font-size:\s*\d+pt/)
        const png = await renderExport(
            'a/note.md',
            'png',
            deps(),
            'dark',
            opts({ pdfFontSize: 18 }),
        )
        expect(png.previewImg).toBeDefined()
    })

    test('base -> md builds a markdown table from resolved rows', async () => {
        const r = await renderExport('Reading.md', 'md', deps())
        expect(r.filename).toBe('Reading.md')
        expect(enc.decode(r.bytes)).toContain('| name | author |')
    })

    test('base -> html builds a styled html table', async () => {
        const r = await renderExport('Reading.md', 'html', deps())
        expect(r.previewHtml).toContain('<th>name</th>')
        expect(r.previewHtml).toContain('<!doctype html>')
    })

    test('drawing -> png returns image bytes + preview img', async () => {
        const r = await renderExport('s.draw', 'png', deps())
        expect(r.filename).toBe('s.png')
        expect(r.mime).toBe('image/png')
        expect(r.previewImg).toStartWith('data:image/png')
        expect(Array.from(r.bytes)).toEqual([1, 2])
    })

    test('throws on a format not valid for the type', async () => {
        await expect(renderExport('s.draw', 'md', deps())).rejects.toThrow()
    })
})

describe('renderPreview (no downloadable bytes for text formats; PDF now runs the real print)', () => {
    test('note pdf preview calls htmlToPdf exactly once with title "note", returns previewPdf equal to the mock bytes, previewHtml/previewImg undefined', async () => {
        let pdfCalls = 0
        let capturedTitle = ''
        const mockBytes = new Uint8Array([9, 8, 7])
        const r = await renderPreview(
            'a/note.md',
            'pdf',
            deps({
                htmlToPdf: async (_html, title) => {
                    pdfCalls++
                    capturedTitle = title
                    return mockBytes
                },
            }),
        )
        expect(pdfCalls).toBe(1)
        expect(capturedTitle).toBe('note')
        expect(r.previewPdf).toEqual(mockBytes)
        expect(r.previewHtml).toBeUndefined()
        expect(r.previewImg).toBeUndefined()
    })

    test('note md preview shows the raw source in a <pre>', async () => {
        const r = await renderPreview('a/note.md', 'md', deps())
        expect(r.previewHtml).toContain('<pre class="exp-rawfile">')
        expect(r.previewHtml).toContain('# Title') // escaped markdown source
    })

    test('base html preview is the rendered table', async () => {
        const r = await renderPreview('Reading.md', 'html', deps())
        expect(r.previewHtml).toContain('<th>name</th>')
    })

    test('drawing preview is an image, never a pdf', async () => {
        let pdfCalls = 0
        const r = await renderPreview(
            's.draw',
            'pdf',
            deps({
                htmlToPdf: async () => {
                    pdfCalls++
                    return new Uint8Array()
                },
            }),
        )
        expect(pdfCalls).toBe(0)
        expect(r.previewImg).toStartWith('data:image/png')
        expect(r.previewHtml).toBeUndefined()
    })

    test('theme threads through to the preview document', async () => {
        const dark = await renderPreview('a/note.md', 'html', deps(), 'dark')
        const light = await renderPreview('a/note.md', 'html', deps(), 'light')
        expect(dark.previewHtml).not.toBe(light.previewHtml) // different theme styles
        // Headless (no DOM), so both fall back to DEFAULT_PALETTE — a NAMED scope's tokens
        // straight from core/src/theme/tokens.ts (bismuth-design/ascii-extended PORTING.md §3d):
        // "light" -> the paper scope's own background, not an arbitrary hardcoded white.
        expect(light.previewHtml).toContain(THEMES.paper.background)
    })
})

// Fixtures for the export-options paths: a calendar base.
const CAL_MD =
    '---\ntype: base\nview: calendar\n---\n'
function optDeps(text: string, rows: any[]): ExportDeps {
    return deps({ read: async () => text, resolveRows: async () => rows })
}

describe('export options — data vs visual / csv', () => {
    test('base -> csv builds a CSV from the resolved rows', async () => {
        const d = optDeps(BASE_MD, [
            {
                file: { name: 'Dune', path: 'Dune.md' } as any,
                note: { author: 'Herbert' },
                formula: {},
            },
        ])
        const r = await renderExport('Reading.md', 'csv', d)
        expect(r.filename).toBe('Reading.csv')
        expect(r.mime).toBe('text/csv')
        expect(enc.decode(r.bytes)).toContain('name,author')
    })

    test('csv export of a non-base file is rejected', async () => {
        await expect(renderExport('a/note.md', 'csv', deps())).rejects.toThrow(
            /only available for bases/,
        )
    })

    test('calendar base + visual mode renders the calendar grid (not a table)', async () => {
        const d = optDeps(CAL_MD, [
            {
                file: { name: '', path: '' } as any,
                note: { title: 'Dentist', date: '2026-06-10' },
                formula: {},
            },
        ])
        const r = await renderExport(
            'Cal.md',
            'html',
            d,
            'dark',
            opts({ mode: 'visual', calStart: '2026-06-15' }),
        )
        expect(r.previewHtml).toContain('exp-cal-month') // calendar grid markup
        expect(r.previewHtml).toContain('Dentist')
        expect(r.previewHtml).toContain('.exp-cal-cell') // injected calendar CSS
        expect(r.previewHtml).not.toContain('<th>') // NOT the flat table
    })

    test('calendar base + data mode still exports the flat table', async () => {
        const d = optDeps(CAL_MD, [
            {
                file: { name: '', path: '' } as any,
                note: { title: 'Dentist', date: '2026-06-10' },
                formula: {},
            },
        ])
        const r = await renderExport(
            'Cal.md',
            'html',
            d,
            'dark',
            opts({ mode: 'data' }),
        )
        expect(r.previewHtml).toContain('<th>') // flat table
        expect(r.previewHtml).not.toContain('exp-cal-month')
    })
})

describe('include/exclude frontmatter', () => {
    const FM_NOTE = '---\ntitle: Foo\ntags: [a]\n---\n# Title\n\nbody text'
    const withFm = (over: Partial<ExportDeps> = {}) =>
        deps({ read: async () => FM_NOTE, ...over })

    test('md export includes frontmatter by default (unchanged historical behavior)', async () => {
        const r = await renderExport('note.md', 'md', withFm())
        expect(enc.decode(r.bytes)).toBe(FM_NOTE)
    })

    test('md export strips frontmatter when includeFrontmatter is false', async () => {
        const r = await renderExport(
            'note.md',
            'md',
            withFm(),
            'dark',
            opts({ includeFrontmatter: false }),
        )
        const text = enc.decode(r.bytes)
        expect(text).toBe('# Title\n\nbody text')
        expect(text).not.toContain('title: Foo')
    })

    test('html export renders frontmatter as its own styled block (single-doc path)', async () => {
        // The single continuous-document path (bodyHtml) renders frontmatter as a distinct
        // .fmatter block (bismuth-design/ascii-extended PORTING.md §3d) rather than letting the raw
        // `---\nkey: val\n---` fence flow through the markdown renderer as mangled prose —
        // unlike the page-break-split path below, which still re-prepends it as raw prose
        // (a marker-delimited section has no single "page 1" HTML doc of its own to hook).
        const r = await renderExport('note.md', 'html', withFm())
        expect(r.previewHtml).toContain('class="fmatter"')
        expect(r.previewHtml).toContain('<span class="fm-k">title:</span> Foo')
        expect(r.previewHtml).toContain('<h1>Title</h1>')
    })

    test('html export excludes frontmatter from the rendered body when off', async () => {
        const r = await renderExport(
            'note.md',
            'html',
            withFm(),
            'dark',
            opts({ includeFrontmatter: false }),
        )
        expect(r.previewHtml).not.toContain('class="fmatter"')
        expect(r.previewHtml).not.toContain('title: Foo')
        expect(r.previewHtml).toContain('<h1>Title</h1>')
    })

    test('a note with no frontmatter is unaffected by the toggle either way', async () => {
        const on = await renderExport(
            'a/note.md',
            'md',
            deps(),
            'dark',
            opts({ includeFrontmatter: true }),
        )
        const off = await renderExport(
            'a/note.md',
            'md',
            deps(),
            'dark',
            opts({ includeFrontmatter: false }),
        )
        expect(enc.decode(on.bytes)).toBe(enc.decode(off.bytes))
    })

    test("a base file's frontmatter (config, not content) never appears regardless of the toggle", async () => {
        const r = await renderExport(
            'Reading.md',
            'md',
            deps(),
            'dark',
            opts({ includeFrontmatter: false }),
        )
        expect(enc.decode(r.bytes)).toContain('| name | author |')
    })
})

describe('markdown-syntax markers (showMarkdownSyntax)', () => {
    const H2_NOTE = '# Title\n\n## Section\n\nbody'
    const withH2 = (over: Partial<ExportDeps> = {}) =>
        deps({ read: async () => H2_NOTE, ...over })

    test('html export hides markdown-syntax markers by default', async () => {
        const r = await renderExport('note.md', 'html', withH2())
        expect(r.previewHtml).not.toContain('content: "## "')
    })

    test('html export shows markdown-syntax markers when the option is on', async () => {
        const r = await renderExport(
            'note.md',
            'html',
            withH2(),
            'dark',
            opts({ showMarkdownSyntax: true }),
        )
        expect(r.previewHtml).toContain('content: "## "')
        expect(r.previewHtml).toContain('content: "###### "')
    })

    test('png export threads the option through the wrapBody path too', async () => {
        let capturedHtml = ''
        const d = withH2({
            htmlToPng: async html => {
                capturedHtml = html
                return { bytes: new Uint8Array(), dataUrl: '' }
            },
        })
        await renderExport(
            'note.md',
            'png',
            d,
            'dark',
            opts({ showMarkdownSyntax: true }),
        )
        expect(capturedHtml).toContain('content: "## "')
    })

    test('md preview (raw source dump) never grows markdown-syntax css, regardless of the option', async () => {
        // renderPreview's md format wraps the raw text in a <pre> via a direct wrapHtmlDocument
        // call that never receives ExportOptions — this guards against a future wiring mistake
        // that threads opts into that call site by mistake.
        const r = await renderPreview(
            'note.md',
            'md',
            withH2(),
            'dark',
            opts({ showMarkdownSyntax: true }),
        )
        expect(r.previewHtml).not.toContain('content: "## "')
    })

    test('drawing pdf export never grows markdown-syntax css, regardless of the option', async () => {
        // Same reasoning: the drawing pdf path wraps a bare <img>, via a direct wrapHtmlDocument
        // call with no ExportOptions in scope.
        let capturedHtml = ''
        const d = deps({
            htmlToPdf: async html => {
                capturedHtml = html
                return new Uint8Array()
            },
        })
        await renderExport(
            's.draw',
            'pdf',
            d,
            'dark',
            opts({ showMarkdownSyntax: true }),
        )
        expect(capturedHtml).not.toContain('content: "## "')
    })
})

describe('PNG export split by page-break markers', () => {
    const MARK = '<!-- pagebreak -->'

    test('no markers -> a single png, filename unchanged', async () => {
        const r = await renderExport('note.md', 'png', deps())
        expect(r.filename).toBe('note.png')
        expect(r.files).toBeUndefined()
    })

    test('one marker -> two numbered png files; the single-result fields mirror page 1', async () => {
        const d = deps({ read: async () => `Page one\n${MARK}\nPage two` })
        const r = await renderExport('note.md', 'png', d)
        expect(r.files?.map(f => f.filename)).toEqual([
            'note-1.png',
            'note-2.png',
        ])
        expect(r.filename).toBe('note-1.png')
        expect(r.previewImg).toStartWith('data:image/png')
    })

    test('many markers -> that many files, each rasterized independently', async () => {
        let calls = 0
        const d = deps({
            read: async () => `one\n${MARK}\ntwo\n${MARK}\nthree`,
            htmlToPng: async html => {
                calls++
                return {
                    bytes: new TextEncoder().encode('PNG:' + html.length),
                    dataUrl: 'data:image/png;base64,AQI=',
                }
            },
        })
        const r = await renderExport('note.md', 'png', d)
        expect(calls).toBe(3)
        expect(r.files?.map(f => f.filename)).toEqual([
            'note-1.png',
            'note-2.png',
            'note-3.png',
        ])
    })

    test('frontmatter never becomes its own page, even with includeFrontmatter: true', async () => {
        const d = deps({
            read: async () =>
                `---\ntitle: Foo\n---\nPage one\n${MARK}\nPage two`,
        })
        const r = await renderExport(
            'note.md',
            'png',
            d,
            'dark',
            opts({ includeFrontmatter: true }),
        )
        expect(r.files).toHaveLength(2) // not 3 — the frontmatter never counts as a page
    })

    test("includeFrontmatter: true puts the frontmatter (as prose) on page 1's rendered doc; false omits it", async () => {
        const rendered: string[] = []
        const d = deps({
            read: async () =>
                `---\ntitle: Foo\n---\nPage one\n${MARK}\nPage two`,
            htmlToPng: async html => {
                rendered.push(html)
                return {
                    bytes: new Uint8Array([1]),
                    dataUrl: 'data:image/png;base64,AQI=',
                }
            },
        })
        await renderExport(
            'note.md',
            'png',
            d,
            'dark',
            opts({ includeFrontmatter: true }),
        )
        expect(rendered[0]).toContain('title: Foo') // page 1 carries the fm as prose
        expect(rendered[1]).not.toContain('title: Foo')
        rendered.length = 0
        await renderExport(
            'note.md',
            'png',
            d,
            'dark',
            opts({ includeFrontmatter: false }),
        )
        expect(rendered[0]).not.toContain('title: Foo')
    })

    test("a base file's rendered table is never split into pages", async () => {
        const d = deps({ read: async () => BASE_MD })
        const r = await renderExport('Reading.md', 'png', d)
        expect(r.files).toBeUndefined()
        expect(r.filename).toBe('Reading.png')
    })

    test('PDF export of a page-break note is a single result — page slicing happens at the canvas level in htmlToPdf.ts, not here', async () => {
        const d = deps({ read: async () => `Page one\n${MARK}\nPage two` })
        const r = await renderExport('note.md', 'pdf', d)
        expect(r.files).toBeUndefined()
        expect(r.filename).toBe('note.pdf')
    })
})

describe('preview shows page separation (sheet per section)', () => {
    const MARK = '<!-- pagebreak -->'
    const PAGED = `Page one body\n${MARK}\nPage two body\n${MARK}\nPage three body`

    // png/html preview a marker-split note as one bordered "sheet" per section. (PDF instead
    // shows the ACTUAL paginated Letter pages — see the pdf-specific test below — because it
    // auto-paginates by height, not just at markers.)
    for (const fmt of ['png', 'html'] as const) {
        test(`${fmt} preview of a page-broken note renders one labeled sheet per section`, async () => {
            const r = await renderPreview(
                'note.md',
                fmt,
                deps({ read: async () => PAGED }),
            )
            const html = r.previewHtml!
            expect(html.match(/class="bismuth-preview-page"/g)).toHaveLength(3)
            expect(html).toContain('page 1 of 3')
            expect(html).toContain('page 3 of 3')
            expect(html).toContain('Page two body')
            expect(html).toContain('.bismuth-preview-page') // the sheet CSS is inlined
        })
    }

    test('pdf preview of a page-broken note shows the real bytes (previewPdf), NOT the sheet-per-section wrappers', async () => {
        const r = await renderPreview(
            'note.md',
            'pdf',
            deps({ read: async () => PAGED }),
        )
        expect(r.previewPdf).toBeDefined()
        expect(r.previewHtml).toBeUndefined()
    })

    test('a note with no page breaks previews WITHOUT sheet wrappers (unchanged)', async () => {
        const r = await renderPreview('a/note.md', 'png', deps())
        expect(r.previewHtml).not.toContain('bismuth-preview-page')
    })

    test("preview sections mirror the export's frontmatter handling (fm on sheet 1 when included, absent when excluded)", async () => {
        const d = deps({
            read: async () =>
                `---\ntitle: Foo\n---\nPage one\n${MARK}\nPage two`,
        })
        const on = await renderPreview(
            'note.md',
            'png',
            d,
            'dark',
            opts({ includeFrontmatter: true }),
        )
        expect(
            on.previewHtml!.match(/class="bismuth-preview-page"/g),
        ).toHaveLength(2) // fm is not a page
        expect(on.previewHtml).toContain('title: Foo')
        const off = await renderPreview(
            'note.md',
            'png',
            d,
            'dark',
            opts({ includeFrontmatter: false }),
        )
        expect(off.previewHtml).not.toContain('title: Foo')
    })

    test('a base preview never gets sheet wrappers', async () => {
        const r = await renderPreview('Reading.md', 'html', deps())
        expect(r.previewHtml).not.toContain('bismuth-preview-page')
    })
})

// Task 6: the export pipeline embeds the prose serif — Libron, the default face, since
// 2026-10-07 (Libron before it, Lora Variable before that, a static serif before that). docFontCss.ts's own
// header comment records the exact shape of the bug this guards against — the export NAMED a
// prose family in its font stack but shipped no file for it, so every export silently fell
// through the stack to Georgia. A test that only checks the `@font-face` STRING is present would
// have passed on that broken build too (the string was always there; only the bytes were
// missing) — this is exactly the mistake this plan already made once with `document.fonts.check`,
// which reports true for a family that resolved to nothing. So this proves resolution the only
// way that can't be faked headlessly: register the bytes the export actually embedded with a real
// font engine and MEASURE a rendered string through the export's own font-family stack, comparing
// it against the same string through Georgia alone.
//
// The font engine is @napi-rs/canvas (core/src/drawing/export.ts already rasterises ink with it),
// but it is a dependency of the `core` workspace, not `app` — and app's own bun test cannot
// resolve an undeclared package (confirmed directly: importing it at the top of this file makes
// bun test fail the whole file with "Cannot find module"). Rather than add it to
// app/package.json, the measurement runs in a short-lived subprocess whose script lives OUTSIDE
// every workspace (a tmp file). The test process resolves the installed package from the `core`
// workspace and hands the subprocess its absolute path, so the script imports it without any
// workspace declaration and without bun auto-install (it runs under `bun --no-install`).
describe('the embedded Libron face actually resolves (task 6)', () => {
    test('a prose run measures a different width through the real embedded face than through Georgia alone', async () => {
        const libronFace = DOC_FACES.find(
            f =>
                f.family === 'Libron' &&
                f.style === 'normal' &&
                f.weight === 400,
        )
        expect(libronFace).toBeDefined()

        // Build the SAME kind of docFontCss the headless (cli) export path builds for real —
        // real file bytes off disk, base64-inlined via the shared faceCss() — since the app's own
        // docFontCss.ts relies on Vite's `?inline`, which is a browser-only transform bun test
        // cannot exercise (confirmed: under plain `bun test` that import resolves to a bare cache
        // file PATH string, not inlined base64, so calling it directly here would silently embed
        // garbage and pass anyway).
        const bytes = await Bun.file(libronNormalPath).arrayBuffer()
        const src = `data:font/woff2;base64,${Buffer.from(bytes).toString('base64')}`
        let askedFor = ''
        const docFontCss = async (proseStack: string) => {
            askedFor = proseStack
            return faceCss([{ ...libronFace!, src }])
        }

        const r = await renderExport('a/note.md', 'html', deps({ docFontCss }))
        const html = enc.decode(r.bytes)

        // The embedder is asked for the document's OWN stacks, so it can ship those faces only.
        expect(askedFor).toBe(
            "'Libron', Georgia, serif, 'Monaspace Xenon', ui-monospace, monospace",
        )
        // Acceptance: a real @font-face block for Libron carrying a data: URI, and the
        // prose stack naming it FIRST (a browser only ever reaches Georgia if this entry misses).
        expect(html).toContain("@font-face{font-family:'Libron'")
        expect(html).toMatch(/src:url\(data:font\/woff2;base64,/)
        expect(html).toContain("'Libron', Georgia, serif")

        // Pull the bytes back out of the RENDERED document (not the ones handed in above) so the
        // measurement proves the whole pipeline, not just the fixture.
        const m =
            /@font-face\{font-family:'Libron';font-style:normal;font-weight:[^;]+;font-display:swap;src:url\((data:font\/woff2;base64,[^)]+)\)/.exec(
                html,
            )
        expect(m).not.toBeNull()
        const embeddedDataUri = m![1]!
        const embeddedBytes = Buffer.from(
            embeddedDataUri.split(',')[1]!,
            'base64',
        )
        expect(embeddedBytes.length).toBeGreaterThan(1000) // a real font file, not a stub

        const canvasPath = Bun.resolveSync(
            '@napi-rs/canvas',
            join(import.meta.dir, '../../../core'),
        )
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`
        const fontFile = join(tmpdir(), `task6-libron-${stamp}.woff2`)
        const scriptFile = join(tmpdir(), `task6-measure-${stamp}.ts`)
        await Bun.write(fontFile, embeddedBytes)
        // The full stack, exactly as the export names it, so the fallback semantics (does the
        // renderer actually try the NEXT entry when the first is unregistered?) are exercised the
        // same way a real browser's font matching would, not just a bare family name in
        // isolation. Registers under the SAME family name the export declares, then measures
        // once before and once after — before registering, 'Libron' genuinely doesn't
        // exist, so the stack must fall through to Georgia and measure IDENTICALLY to it. That is
        // the original bug's exact shape, reproduced on purpose as a sanity check the real
        // assertion depends on.
        await Bun.write(
            scriptFile,
            `const { createCanvas, GlobalFonts } = await import(process.argv[3])
const PANGRAM = 'The quick brown fox jumps over the lazy dog 0123456789'
const stack = "16px 'Libron', Georgia, serif"
const canvas = createCanvas(10, 10)
const ctx = canvas.getContext('2d')
ctx.font = stack
const beforeRegistering = ctx.measureText(PANGRAM).width
ctx.font = '16px Georgia'
const georgiaWidth = ctx.measureText(PANGRAM).width
const bytes = await Bun.file(process.argv[2]).arrayBuffer()
const key = GlobalFonts.register(Buffer.from(bytes), 'Libron')
// skia caches a font-family list's resolution for the process, so re-reading the identical list
// returns the stale Georgia fallback; the trailing generic makes it a fresh list with the same order
ctx.font = "16px 'Libron', Georgia, serif, sans-serif"
const libronWidth = ctx.measureText(PANGRAM).width
console.log(JSON.stringify({ beforeRegistering, georgiaWidth, libronWidth, registered: key !== null }))
`,
        )
        try {
            const proc = Bun.spawn(
                [
                    process.execPath,
                    '--no-install',
                    'run',
                    scriptFile,
                    fontFile,
                    canvasPath,
                ],
                { stdout: 'pipe', stderr: 'pipe' },
            )
            const [stdout, stderr, exitCode] = await Promise.all([
                new Response(proc.stdout).text(),
                new Response(proc.stderr).text(),
                proc.exited,
            ])
            if (exitCode !== 0) {
                throw new Error(
                    `font measurement subprocess exited ${exitCode}: ${stderr}`,
                )
            }
            const result = JSON.parse(stdout) as {
                beforeRegistering: number
                georgiaWidth: number
                libronWidth: number
                registered: boolean
            }

            expect(result.registered).toBe(true)
            // Sanity: unregistered, the export's own stack collapses onto Georgia exactly — the
            // original bug's shape. If this ever failed, the proof below would be meaningless.
            expect(result.beforeRegistering).toBe(result.georgiaWidth)
            // The proof: registering the REAL bytes this export embeds changes the measured
            // width of the export's own font stack, and it no longer collapses onto Georgia's.
            expect(result.libronWidth).toBeGreaterThan(0)
            expect(result.libronWidth).not.toBe(result.georgiaWidth)
        } finally {
            await Promise.all([
                unlink(fontFile).catch(() => {}),
                unlink(scriptFile).catch(() => {}),
            ])
        }
        // 30s: the subprocess loads a 28 MB native Skia library, which takes over 5s under machine load
    }, 30_000)
})

describe('facesNamed embeds only the families the stack names', () => {
    const families = (stack: string) => [
        ...new Set(facesNamed(DOC_FACES, stack).map(f => f.family)),
    ]
    test('the default Libron stack ships Libron + the mono, never Plex or Lora', () => {
        expect(families("'Libron', Georgia, serif")).toEqual([
            'Libron',
            'Monaspace Xenon',
        ])
    })
    test('the Plex stack ships Plex + the mono, never Libron or Lora', () => {
        expect(families("'IBM Plex Serif', Georgia, serif")).toEqual([
            'IBM Plex Serif',
            'Monaspace Xenon',
        ])
    })
    test('the Lora stack ships Lora + the mono, never Plex', () => {
        expect(families("'Lora Variable', Lora, Georgia, serif")).toEqual([
            'Lora Variable',
            'Monaspace Xenon',
        ])
    })
    test('a stack read back off the DOM with double quotes still matches', () => {
        expect(families('"IBM Plex Serif", Georgia, serif')).toContain(
            'IBM Plex Serif',
        )
    })
    test('an all-mono prose stack ships no serif at all', () => {
        expect(
            families("'Monaspace Neon', ui-monospace, monospace"),
        ).toEqual(['Monaspace Xenon', 'Monaspace Neon'])
    })
})

describe('typed tables', () => {
    const TABLE_NOTE =
        '> [!note] Plan\n> | a | b |\n> | --- | --: |\n> | 1 | 2 |\n'
    // stands in for the app's typer: marks each table and contributes a head rule
    const typeTables: ExportDeps['typeTables'] = async (html, palette) => ({
        html: html.replace(/<table>/g, '<table class="bismuth-table">'),
        css: `.typed-probe{color:${palette.scheme}}`,
    })

    test('a note table, a callout table included, goes through the typer and its css reaches the head', async () => {
        const r = await renderExport(
            'a/note.md',
            'html',
            deps({ read: async () => TABLE_NOTE, typeTables }),
        )
        const text = enc.decode(r.bytes)
        expect(text).toContain('<table class="bismuth-table">')
        expect(text).toMatch(/<style>[^<]*\.typed-probe\{/)
    })

    test('a page-broken note keeps the typed css when the last page has no table', async () => {
        const r = await renderPreview(
            'a/note.md',
            'html',
            deps({
                read: async () =>
                    `${TABLE_NOTE}\n<!-- pagebreak -->\n\nprose only\n`,
                typeTables,
            }),
        )
        expect(r.previewHtml).toContain('.typed-probe{')
        expect(r.previewHtml).toContain('<table class="bismuth-table">')
    })

    for (const [label, reason] of [
        ['a DOM event', () => new Event('error')],
        ['a plain object', () => ({ type: 'error' })],
    ] as const) {
        test(`a typer that rejects with ${label} still previews and exports the untyped table`, async () => {
            const warn = console.warn
            console.warn = () => {}
            try {
                const failing: ExportDeps['typeTables'] = () =>
                    Promise.reject(reason())
                const d = deps({ read: async () => TABLE_NOTE, typeTables: failing })
                const p = await renderPreview('a/note.md', 'html', d)
                expect(p.previewHtml).toContain('<table>')
                const r = await renderExport('a/note.md', 'html', d)
                const text = enc.decode(r.bytes)
                expect(text).toContain('<table>')
                expect(text).toContain('table:not(.bismuth-table) th')
            } finally {
                console.warn = warn
            }
        })
    }

    test('a visual calendar goes through the typer, and one it fails on keeps its empty mounts', async () => {
        const base = (view: string) => async () => `---\ntype: base\nview: ${view}\n---\n`
        const seen: string[] = []
        const spy: ExportDeps['typeTables'] = async html => {
            seen.push(html)
            return { html: html.replace('exp-cal-title', 'exp-cal-title typed'), css: '.typed-probe{}' }
        }
        const opts = { ...defaultExportOptions(), mode: 'visual' as const }
        const run = async (view: string, typer?: ExportDeps['typeTables']) =>
            enc.decode((await renderExport('a/cal.md', 'html', deps({ read: base(view), typeTables: typer }), 'dark', opts)).bytes)
        const out = await run('calendar', spy)
        expect(seen).toHaveLength(1)
        expect(out).toContain('exp-cal-title typed')
        expect(out).toContain('.typed-probe{}')
        expect(out).toContain('.exp-cal-cell')
        await run('cards', spy)
        expect(seen).toHaveLength(1)
        const warn = console.warn
        console.warn = () => {}
        try {
            expect(await run('calendar', () => Promise.reject(new Error('no')))).toContain('data-cell-edges="top left bottom" data-cell-heavy="bottom"></span>')
        } finally {
            console.warn = warn
        }
    })

    test('with no typer (the cli) a table keeps the bordered fallback', async () => {
        const r = await renderExport(
            'a/note.md',
            'html',
            deps({ read: async () => TABLE_NOTE }),
        )
        const text = enc.decode(r.bytes)
        expect(text).toContain('<table>')
        expect(text).toContain('table:not(.bismuth-table) th')
    })
})
