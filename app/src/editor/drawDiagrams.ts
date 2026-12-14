// app/src/editor/drawDiagrams.ts — mounts a Diagram onto every ```mermaid and ```vega-lite code block inside
// rendered markdown HTML: a base card face, a markdown property, a flashcard, a `.md` transclusion,
// a callout's body. Those bodies are HTML STRINGS (renderMarkdown / renderNoteBody → innerHTML),
// which cannot hold a Solid component, so each block renderMarkdown marked `data-bismuth-diagram`
// is adopted after the string lands, one Solid root per block, in the block's own place — the
// same shape as ui/table/typeTables.ts.
import { createEffect, onCleanup } from 'solid-js'
import { render } from 'solid-js/web'
import Diagram from './Diagram'
import { isDiagramLang } from './diagramInks'

/** The marker renderMarkdown puts on a diagram fence's `<pre>`; its value is the language. */
export const DIAGRAM_PRE_SELECTOR = 'pre[data-bismuth-diagram]'

/** Mount a Diagram onto every marked block under `host`. Returns a disposer. */
export function drawDiagrams(host: HTMLElement): () => void {
    const disposers: (() => void)[] = []
    for (const pre of Array.from(host.querySelectorAll<HTMLElement>(DIAGRAM_PRE_SELECTOR))) {
        const lang = pre.dataset.bismuthDiagram ?? ''
        // a note's own raw HTML can carry the attribute with anything in it
        if (!isDiagramLang(lang)) continue
        // marked ends a code block's text with a newline
        const source = (pre.textContent ?? '').replace(/\n$/, '')
        const mount = document.createElement('div')
        pre.replaceWith(mount)
        // Called directly (no JSX), so this stays a plain .ts module.
        disposers.push(render(() => Diagram({ lang, source }), mount))
    }
    return () => disposers.forEach(d => d())
}

/** In a component whose element takes rendered markdown through `innerHTML`: draw its diagrams
 *  each time `source` changes. Call it AFTER the element is built, so the effect runs after the
 *  `innerHTML` binding and tears its roots down before the next pass. */
export function createDrawnDiagrams(
    host: () => HTMLElement | undefined,
    source: () => unknown,
): void {
    createEffect(() => {
        void source()
        const el = host()
        if (el) onCleanup(drawDiagrams(el))
    })
}
