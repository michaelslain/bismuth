// app/src/export/exporters.ts
import { typeListMarkers } from './listMarkers'
import { renderMarkdown } from '../bases/markdown'
import {
    wrapHtmlDocument,
    escapeHtml,
    frontmatterBlockHtml,
} from './htmlTemplate'
import { tableToMarkdown } from './mdTable'
import { tableToCsv } from './csvTable'
import { tableToHtml } from './rowsHtml'
import { baseToTable } from './baseTable'
import { baseViewHtml } from './baseView'
import { snapshotToHtmlTable } from './sheetHtml'
import { formatsFor, ext, stemName } from './formats'
import { defaultExportOptions } from './options'
import { paletteFor } from './exportTheme'
import { mathCss, mathFaces } from './mathCss'
import { parseFrontmatter } from '../../../core/src/frontmatter'
import { isBaseText } from '../../../core/src/bases/baseFile'
import { stripFrontmatter } from '../bases/cardBodySplit'
import { pageSections } from './pageBreaks'
import { whenMathReady } from '../editor/katexLoader'
import { CELL_EDGES_ATTR } from '../ui/ascii/cellEdgesMount'
import { inkifyMarkdown } from './inkHtml'
import { keepBlankLines } from './blankLines'
import type {
    ExportFormat,
    ExportResult,
    ExportPreview,
    ExportDeps,
    ExportTheme,
    ExportOptions,
    ThemePalette,
} from './types'

import { withoutSignatures } from '../signedUrl'
import { fetchAssetOverHttp, inlineSignedImages } from './inlineAssets'

const TEXT = new TextEncoder()

// A note's markdown rendered for export: blank lines kept, and every list marker written as text in
// the app's register (listMarkers.ts), so no engine draws a native marker or checkbox.
const noteMarkup = (md: string): string =>
    typeListMarkers(renderMarkdown(keepBlankLines(md)))

// The rendered body of a text-ish file, plus any view-specific CSS to inject into the
// document head (empty for prose/sheet/data-table; populated for a visual base view).
// Drawings are raster and don't go through here.
// `prose` marks the ONE branch that is a rendered note: it gets the app's prose typography in the
// exported document (face + editor.lineHeight — htmlTemplate.styles()). A sheet's table and a
// base's view are chrome, not prose, and stay on the UI font exactly as the app renders them.
async function bodyHtml(
    path: string,
    deps: ExportDeps,
    opts: ExportOptions,
    palette: ThemePalette,
): Promise<{ html: string; css: string; prose: boolean }> {
    const kind = ext(path)
    if (kind === 'sheet')
        return {
            html: snapshotToHtmlTable(
                JSON.parse((await deps.read(path)) || '{}'),
            ),
            css: '',
            prose: false,
        }
    const text = await deps.read(path)
    // A base (`type: base` md, or a `.base.jsonl`, detected by content) renders as its chosen view: "visual" → the view AS ITS KIND
    // (calendar grid / cards / kanban / list); "data" → the view's flat table. Any other
    // md is prose.
    if (isBaseText(text)) {
        if (opts.mode === 'visual') {
            const v = await baseViewHtml(path, deps, opts, palette)
            // a calendar's grid is typed like a note's tables; what else a view draws stays as it is
            if (!v.body.includes(CELL_EDGES_ATTR)) return { html: v.body, css: v.css, prose: false }
            const typed = await withTypedEdges(v.body, deps, palette)
            return { html: typed.html, css: typed.css + v.css, prose: false }
        }
        return {
            html: tableToHtml(await baseToTable(path, deps)),
            css: '',
            prose: false,
        }
    }
    if (kind === 'md') {
        // A note's ```draw fences become real pictures here (inkHtml.ts) — an ATTACHED fence
        // composited over the block it annotates, a STANDALONE one as a block image reserving
        // its own height. Skipping this step is what made a note's ink export as a wall of
        // base64 inside a grey code block: nothing outside app/src/editor/ knew a ```draw
        // fence from any other fence, so marked rendered it as ordinary code.
        if (!opts.includeFrontmatter) {
            const ink = await inkifyMarkdown(
                stripFrontmatter(text),
                deps,
                palette.scheme,
            )
            const typed = await typedTables(
                noteMarkup(ink.text),
                deps,
                palette,
            )
            return { html: typed.html, css: ink.css + typed.css, prose: true }
        }
        // Render frontmatter as its own styled block (2px accent left border, design/
        // ascii-extended PORTING.md §3d) instead of letting the raw `---\nkey: val\n---`
        // fence flow through the markdown renderer, which has no frontmatter concept of
        // its own and would render it as a stray <hr> + paragraph text.
        const { data, body } = parseFrontmatter(text)
        const ink = await inkifyMarkdown(body, deps, palette.scheme)
        const typed = await typedTables(
            noteMarkup(ink.text),
            deps,
            palette,
        )
        return {
            html: frontmatterBlockHtml(data) + typed.html,
            css: ink.css + typed.css,
            prose: true,
        }
    }
    throw new Error(`No HTML body for ${kind || 'this file'}`)
}

// A note's markdown tables become the typed Bismuth table the app shows (the `+ - | =` grid, the
// shared cell rules, column alignment), with the CSS that paints them for the document's head. The
// typing mounts the app's own table component, so it is a dep the app supplies; a headless caller
// (the cli) leaves it out and its tables keep the bordered fallback in htmlTemplate.ts. A typer
// that fails falls back the same way, so a table costs its typing, never the export. Its
// ```mermaid and ```vega-lite blocks are drawn first (drawnDiagrams), so every rendered note body
// passes through both.
async function typedTables(
    rendered: string,
    deps: ExportDeps,
    palette: ThemePalette,
): Promise<{ html: string; css: string }> {
    return withTypedEdges(await drawnDiagrams(rendered, deps, palette), deps, palette)
}

// The typing step alone, with its fallback: the body as it came.
async function withTypedEdges(
    html: string,
    deps: ExportDeps,
    palette: ThemePalette,
): Promise<{ html: string; css: string }> {
    if (!deps.typeTables) return { html, css: '' }
    try {
        return await deps.typeTables(html, palette)
    } catch (err) {
        console.warn('export: typing failed, tables and calendars keep the plain fallback', err)
        return { html, css: '' }
    }
}

// A note's ```mermaid and ```vega-lite blocks drawn as SVG, through the dep the app supplies; a headless caller has
// none and the blocks stay code. A draw that fails keeps the code the same way, so a diagram costs
// its drawing, never the export.
async function drawnDiagrams(
    html: string,
    deps: ExportDeps,
    palette: ThemePalette,
): Promise<string> {
    if (!deps.drawDiagrams) return html
    try {
        return await deps.drawDiagrams(html, palette)
    } catch (err) {
        console.warn('export: diagram drawing failed, diagrams stay code', err)
        return html
    }
}

// Render a file's HTML body, guaranteeing math is actually rendered (not blank). The
// shared renderMath returns "" until the lazy KaTeX chunk loads and relies on a live-DOM
// upgrade — which can't reach a static export string / off-screen iframe. So if the first
// render left unrendered math placeholders (`data-math=`), wait for KaTeX and re-render.
// Matches an UNRENDERED math placeholder span (precise — a bare "data-math=" substring
// would also trip on prose/code that mentions the attribute).
const UNRENDERED_MATH = /<span class="bismuth-math[^"]*" data-math=/
async function renderedBody(
    path: string,
    deps: ExportDeps,
    opts: ExportOptions,
    palette: ThemePalette,
): Promise<{ html: string; css: string; prose: boolean }> {
    const first = await bodyHtml(path, deps, opts, palette)
    if (!UNRENDERED_MATH.test(first.html)) return first // no math, or already rendered
    await whenMathReady()
    return bodyHtml(path, deps, opts, palette)
}

// Wrap a rendered body in a standalone document, inlining a self-contained KaTeX
// stylesheet (fonts as data: URIs) when the body contains rendered math, plus any
// view-specific CSS (`extraCss`) for a visual base export. The .html download and the
// off-screen iframe the PDF/PNG rasterizers snapshot can't reach the app's loaded
// stylesheets, so both are inlined here.
async function wrapBody(
    body: string,
    name: string,
    palette: ThemePalette,
    deps: ExportDeps,
    extraCss = '',
    fontSizePt?: number,
    // ExportOptions.showMarkdownSyntax, threaded through from every call site below (all of
    // which have `opts` in hand — this is the one function real prose funnels through).
    showMarkdownSyntax = false,
    // Rendered note prose (vs a base view / sheet table / raw dump) — see bodyHtml. Turns on the
    // app's prose face + the user's editor.lineHeight in the exported document.
    prose = false,
): Promise<string> {
    // `class="katex` is the marker KaTeX emits around rendered math (display or inline) —
    // far more precise than a bare "katex" substring. The inline CSS comes from
    // deps.katexCss() (env-specific; see ExportDeps) so this module stays bun-compilable
    // for headless consumers (the cli binary).
    // Document faces first: they are unconditional (every note has prose), where the maths faces
    // ride on whether the note actually rendered any.
    const hasMath = body.includes('class="katex')
    const math = hasMath ? palette.math : undefined
    const stack = [
        ...new Set([palette.proseFont, palette.monoFont, prose ? palette.headingFont : '', math ? mathFaces(math) : '']),
    ]
        .filter(Boolean)
        .join(', ')
    const docFonts = deps.docFontCss
        ? `<style>${await deps.docFontCss(stack, body)}</style>`
        : ''
    const katex = hasMath
        ? `<style>${await deps.katexCss()}${math ? `\n${mathCss(math)}` : ''}</style>`
        : ''
    const view = extraCss ? `<style>${extraCss}</style>` : ''
    // `fontSizePt` is passed only by the PDF path (the user's chosen body size); other formats
    // leave it undefined so they keep their intrinsic sizing.
    return wrapHtmlDocument(
        body,
        name,
        palette,
        docFonts + view + katex,
        fontSizePt,
        showMarkdownSyntax,
        prose,
    )
}

// Render one `<!-- pagebreak -->`-delimited section (raw markdown, from pageSections) to an
// HTML fragment. Same math-guard as renderedBody: re-render once KaTeX is ready if the first
// pass left an unrendered placeholder. Shared by the PNG page-splitter (each fragment gets
// its own wrapped document) and the paged preview (fragments stack as visual "sheets").
async function renderSectionHtml(
    section: string,
    deps: ExportDeps,
    palette: ThemePalette,
): Promise<{ html: string; css: string }> {
    // Ink first, for the same reason bodyHtml does it: a ```draw fence in a page-broken note
    // is still ink, and a section rendered without this step exports its drawings as base64.
    const ink = await inkifyMarkdown(section, deps, palette.scheme)
    let html = noteMarkup(ink.text)
    if (UNRENDERED_MATH.test(html)) {
        await whenMathReady()
        html = noteMarkup(ink.text)
    }
    const typed = await typedTables(html, deps, palette)
    return { html: typed.html, css: ink.css + typed.css }
}

// The md/csv preview shows the file's own lines: one row per line, never wrapped (the base
// `pre` rule wraps at hyphens, splitting a date across two lines), scrolled sideways instead.
const RAW_FILE_CSS = `<style>pre.exp-rawfile { white-space: pre; word-break: normal; overflow-x: auto; }</style>`

// The paged-preview stylesheet: each page-break-delimited section renders inside its own
// bordered "sheet" with a small page label, so the pane VISUALIZES exactly where the export
// splits pages (PNG: one file per sheet; PDF: a forced page boundary at each gap; HTML: a
// forced break when the exported file is printed).
function previewPagesCss(p: ThemePalette): string {
    return `
  .bismuth-preview-page { border: 1px solid ${p.border}; border-radius: 8px;
    padding: 1.1rem 1.4rem 1.3rem; margin: 0 0 1.6rem; }
  .bismuth-preview-page:last-child { margin-bottom: 0; }
  .bismuth-preview-pagelabel { font-size: 10.5px; font-weight: 600;
    color: ${p.muted}; margin: 0 0 0.75rem; }
  .bismuth-preview-pagelabel + * { margin-top: 0; }
`
}

// The <body> of the paged preview: one labeled sheet per rendered section. Pure over the
// already-rendered fragments; exercised via renderPreview in exporters.test.ts.
function previewPagesBody(sectionHtmls: string[]): string {
    const n = sectionHtmls.length
    return sectionHtmls
        .map(
            (html, i) =>
                `<section class="bismuth-preview-page"><div class="bismuth-preview-pagelabel">page ${i + 1} of ${n}</div>\n${html}</section>`,
        )
        .join('\n')
}

// The page-break section model for a path, or null when page-splitting doesn't apply (a
// non-md file, a base, or a note with no real page breaks). Single source for the PNG
// export's file-per-page split AND the preview's sheet-per-page rendering.
async function pageBreakSections(
    path: string,
    deps: ExportDeps,
    opts: ExportOptions,
): Promise<string[] | null> {
    if (ext(path) !== 'md') return null
    const raw = await deps.read(path)
    if (isBaseText(raw)) return null
    const sections = pageSections(raw, opts.includeFrontmatter)
    return sections.length > 1 ? sections : null
}

// The exact markdown text a `md` export would write — also shown (in a <pre>) as the
// md-format preview so it isn't blank.
async function markdownText(
    path: string,
    deps: ExportDeps,
    opts: ExportOptions,
): Promise<string> {
    const text = await deps.read(path)
    // A `type: base` md exports its chosen view's table as a markdown table (no frontmatter in
    // that output regardless); any other md is its own text, minus frontmatter when excluded.
    if (isBaseText(text))
        return tableToMarkdown(await baseToTable(path, deps))
    return opts.includeFrontmatter ? text : stripFrontmatter(text)
}

// CSV is base-only (a flat-table format). Non-base files have no sensible CSV form.
async function csvText(
    path: string,
    deps: ExportDeps,
): Promise<string> {
    const text = await deps.read(path)
    if (!isBaseText(text))
        throw new Error('CSV export is only available for bases')
    return tableToCsv(await baseToTable(path, deps))
}

/**
 * Compute what the export tab displays for (path, format, theme, options). Never produces
 * downloadable export bytes for the text formats, so flipping formats/options stays cheap there.
 *
 * The PDF preview is the EXCEPTION: it now runs the REAL print (`deps.htmlToPdf`) and hands the
 * actual PDF bytes back as `previewPdf` — the same bytes the download produces, rendered by the
 * app's PdfPages pdf.js stack, so preview and output can never disagree page-for-page. (PNG/HTML
 * previews stay the lightweight rendered HTML.)
 */
export async function renderPreview(
    path: string,
    format: ExportFormat,
    deps: ExportDeps,
    theme: ExportTheme = 'dark',
    opts: ExportOptions = defaultExportOptions(),
): Promise<ExportPreview> {
    const kind = ext(path)
    const name = stemName(path)
    const palette = paletteFor(theme, opts.palette)

    if (kind === 'draw') {
        const { dataUrl } = await deps.drawingToPng(
            await deps.read(path),
            theme,
        )
        return { previewImg: dataUrl }
    }
    if (format === 'md') {
        const pre = `<pre class="exp-rawfile">${escapeHtml(await markdownText(path, deps, opts))}</pre>`
        return { previewHtml: wrapHtmlDocument(pre, name, palette, RAW_FILE_CSS) }
    }
    if (format === 'csv') {
        const pre = `<pre class="exp-rawfile">${escapeHtml(await csvText(path, deps))}</pre>`
        return { previewHtml: wrapHtmlDocument(pre, name, palette, RAW_FILE_CSS) }
    }
    // PDF previews as the REAL bytes the download produces — same engine, same print, so preview
    // and output can never disagree. `PdfPages` (ExportView.tsx) renders the pdf.js page stack.
    if (format === 'pdf') {
        const { html, css, prose } = await renderedBody(
            path,
            deps,
            opts,
            palette,
        )
        const doc = await wrapBody(
            html,
            name,
            palette,
            deps,
            css,
            opts.pdfFontSize,
            opts.showMarkdownSyntax,
            prose,
        )
        return { previewPdf: await deps.htmlToPdf(doc, name) }
    }
    // A page-broken note previews as one visually distinct "sheet" per section — the same
    // pageSections model the PNG export writes files from and the PDF forces breaks at, so
    // what the preview separates is exactly what the export separates.
    const sections = await pageBreakSections(path, deps, opts)
    if (sections) {
        const htmls: string[] = []
        let inkCss = ''
        for (const s of sections) {
            const r = await renderSectionHtml(s, deps, palette)
            htmls.push(r.html)
            if (r.css && !inkCss.includes(r.css)) inkCss += r.css
        }
        return {
            previewHtml: await wrapBody(
                previewPagesBody(htmls),
                name,
                palette,
                deps,
                previewPagesCss(palette) + inkCss,
                undefined,
                opts.showMarkdownSyntax,
                // pageBreakSections only ever returns for a non-base .md, so every
                // section here is note prose.
                true,
            ),
        }
    }
    // html + pdf + png share the same rendered HTML body (+ view CSS).
    const { html, css, prose } = await renderedBody(path, deps, opts, palette)
    return {
        previewHtml: await wrapBody(
            html,
            name,
            palette,
            deps,
            css,
            undefined,
            opts.showMarkdownSyntax,
            prose,
        ),
    }
}

/** Render a file to the chosen format, producing downloadable bytes. Impure I/O via `deps`. */
export async function renderExport(
    path: string,
    format: ExportFormat,
    deps: ExportDeps,
    theme: ExportTheme = 'dark',
    opts: ExportOptions = defaultExportOptions(),
): Promise<ExportResult> {
    // csv is base-conditional (not in the extension-keyed matrix); csvText enforces base-ness.
    if (format !== 'csv' && !formatsFor(path).includes(format)) {
        throw new Error(
            `Cannot export ${ext(path) || 'this file'} as ${format}`,
        )
    }
    const name = stemName(path)
    const kind = ext(path)
    const palette = paletteFor(theme, opts.palette)

    switch (format) {
        case 'md': {
            const md = await markdownText(path, deps, opts)
            return {
                bytes: TEXT.encode(md),
                mime: 'text/markdown',
                filename: `${name}.md`,
            }
        }
        case 'csv': {
            const csv = await csvText(path, deps)
            return {
                bytes: TEXT.encode(csv),
                mime: 'text/csv',
                filename: `${name}.csv`,
            }
        }
        case 'html': {
            const { html, css, prose } = await renderedBody(
                path,
                deps,
                opts,
                palette,
            )
            const doc = await wrapBody(
                html,
                name,
                palette,
                deps,
                css,
                undefined,
                opts.showMarkdownSyntax,
                prose,
            )
            return {
                // The saved file holds its images and no url signature; the preview, which shows
                // images from the running core, keeps the signed addresses.
                bytes: TEXT.encode(
                    withoutSignatures(await inlineSignedImages(doc, fetchAssetOverHttp)),
                ),
                mime: 'text/html',
                filename: `${name}.html`,
                previewHtml: doc,
            }
        }
        case 'pdf': {
            if (kind === 'draw') {
                const { dataUrl } = await deps.drawingToPng(
                    await deps.read(path),
                    theme,
                )
                const pdf = await deps.htmlToPdf(
                    wrapHtmlDocument(`<img src="${dataUrl}">`, name, palette),
                    name,
                )
                return {
                    bytes: pdf,
                    mime: 'application/pdf',
                    filename: `${name}.pdf`,
                    previewImg: dataUrl,
                }
            }
            const { html, css, prose } = await renderedBody(
                path,
                deps,
                opts,
                palette,
            )
            const doc = await wrapBody(
                html,
                name,
                palette,
                deps,
                css,
                opts.pdfFontSize,
                opts.showMarkdownSyntax,
                prose,
            )
            const pdf = await deps.htmlToPdf(doc, name)
            return {
                bytes: pdf,
                mime: 'application/pdf',
                filename: `${name}.pdf`,
                previewHtml: doc,
            }
        }
        case 'png': {
            // Drawings rasterize directly; every other file type rasterizes its rendered HTML
            // body (same self-contained doc the PDF path uses) to a single PNG via html2canvas.
            if (kind === 'draw') {
                const { bytes, dataUrl } = await deps.drawingToPng(
                    await deps.read(path),
                    theme,
                )
                return {
                    bytes,
                    mime: 'image/png',
                    filename: `${name}.png`,
                    previewImg: dataUrl,
                }
            }
            // A plain (non-base) note with `<!-- pagebreak -->` markers can't fit more than one page
            // in a single raster image — PDF instead slices ONE document into many pages (htmlToPdf.ts
            // reads the same marker off the rendered canvas), but a PNG has no such "many pages, one
            // file" container, so each marker-delimited section renders + rasterizes to its OWN file
            // (`name-1.png`, `name-2.png`, …). A note with no markers takes the single-file path
            // below exactly as before (pageBreakSections returns null then). The section model is
            // shared with renderPreview's sheet-per-page rendering, so preview and export agree;
            // frontmatter rides page 1 when included but never becomes a page of its own.
            {
                const sections = await pageBreakSections(path, deps, opts)
                if (sections) {
                    const files: { filename: string; bytes: Uint8Array }[] = []
                    let firstDataUrl: string | undefined
                    for (let i = 0; i < sections.length; i++) {
                        // `name` alone (not "name (page N)") — a page-broken PNG export names
                        // "i / total" position, and this title only ever reaches a <title> tag on a
                        // doc that's about to be rasterized to PNG (never seen), so it stays bare.
                        const section = await renderSectionHtml(
                            sections[i],
                            deps,
                            palette,
                        )
                        const doc = await wrapBody(
                            section.html,
                            name,
                            palette,
                            deps,
                            section.css,
                            undefined,
                            opts.showMarkdownSyntax,
                            // pageBreakSections only ever returns for a non-base .md, so every
                            // section here is note prose.
                            true,
                        )
                        const { bytes, dataUrl } = await deps.htmlToPng(doc)
                        if (i === 0) firstDataUrl = dataUrl
                        files.push({ filename: `${name}-${i + 1}.png`, bytes })
                    }
                    return {
                        bytes: files[0].bytes,
                        mime: 'image/png',
                        filename: files[0].filename,
                        previewImg: firstDataUrl,
                        files,
                    }
                }
            }
            const { html, css, prose } = await renderedBody(
                path,
                deps,
                opts,
                palette,
            )
            const doc = await wrapBody(
                html,
                name,
                palette,
                deps,
                css,
                undefined,
                opts.showMarkdownSyntax,
                prose,
            )
            const { bytes, dataUrl } = await deps.htmlToPng(doc)
            return {
                bytes,
                mime: 'image/png',
                filename: `${name}.png`,
                previewImg: dataUrl,
            }
        }
    }
}
