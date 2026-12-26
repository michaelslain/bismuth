// app/src/export/exportDiagrams.ts — ```mermaid diagrams and ```vega-lite plots in an html/pdf/png
// export. The body is an HTML string headed for a standalone document, so each block renderMarkdown marked
// `data-bismuth-diagram` is drawn to SVG here, in the export palette's inks rather than the live
// theme's (a "light" export is paper even under a dark app), and the SVG replaces the block. A
// block its library cannot read keeps its source as code. The app supplies this through ExportDeps
// (it loads the drawing libraries, which the cli's headless export never bundles). Math in a plot's
// text is set over its SVG and written into the HTML (editor/plotMath.ts): the document runs no
// script.
import { renderDiagram } from '../editor/diagramRender'
import { inksFromPalette, isDiagramLang } from '../editor/diagramInks'
import { bakePlotMath } from '../editor/plotMath'
import type { ThemePalette } from './types'

const MARKER = 'data-bismuth-diagram'

/** Draw every marked block in `html`. Returns `html` untouched when it holds none. */
export async function drawExportDiagrams(html: string, palette: ThemePalette): Promise<string> {
    if (!html.includes(MARKER)) return html
    const host = document.createElement('template')
    host.innerHTML = html
    const inks = inksFromPalette(palette)
    const blocks = Array.from(host.content.querySelectorAll<HTMLElement>(`pre[${MARKER}]`))
    for (const pre of blocks) {
        const lang = pre.dataset.bismuthDiagram ?? ''
        if (!isDiagramLang(lang)) continue
        const source = (pre.textContent ?? '').replace(/\n$/, '')
        const r = await renderDiagram(lang, source, inks)
        if (!('svg' in r)) continue
        const fig = document.createElement('div')
        fig.className = 'bismuth-diagram'
        fig.innerHTML = r.svg
        pre.replaceWith(fig)
        if (lang !== 'vega-lite' || !fig.querySelector('svg')?.textContent?.includes('$')) continue
        try {
            await bakePlotMath(fig)
        } catch (err) {
            console.warn('export: plot math failed, its labels keep their source', err)
            fig.innerHTML = r.svg
        }
    }
    return host.innerHTML
}
