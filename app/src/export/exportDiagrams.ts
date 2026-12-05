// app/src/export/exportDiagrams.ts — ```mermaid diagrams in an html/pdf/png export. The body is an
// HTML string headed for a standalone document, so each block renderMarkdown marked
// `data-bismuth-mermaid` is drawn to SVG here, in the export palette's inks rather than the live
// theme's (a "light" export is paper even under a dark app), and the SVG replaces the block. A
// block mermaid cannot read keeps its source as code. The app supplies this through ExportDeps
// (it loads mermaid, which the cli's headless export never bundles).
import { renderDiagram } from '../editor/mermaidRender'
import { inksFromPalette } from '../editor/mermaidTheme'
import type { ThemePalette } from './types'

const MARKER = 'data-bismuth-mermaid'

/** Draw every marked mermaid block in `html`. Returns `html` untouched when it holds none. */
export async function drawExportDiagrams(html: string, palette: ThemePalette): Promise<string> {
    if (!html.includes(MARKER)) return html
    const host = document.createElement('template')
    host.innerHTML = html
    const inks = inksFromPalette(palette)
    const blocks = Array.from(host.content.querySelectorAll<HTMLElement>(`pre[${MARKER}]`))
    for (const pre of blocks) {
        const source = (pre.textContent ?? '').replace(/\n$/, '')
        const r = await renderDiagram(source, inks)
        if (!('svg' in r)) continue
        const fig = document.createElement('div')
        fig.className = 'bismuth-mermaid'
        fig.innerHTML = r.svg
        pre.replaceWith(fig)
    }
    return host.innerHTML
}
