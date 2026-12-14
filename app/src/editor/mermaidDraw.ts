// app/src/editor/mermaidDraw.ts
//
// Draws a ```mermaid source to raw SVG. Reached only through diagramRender.ts's dynamic import, so
// mermaid (large) loads on the first diagram and never at boot. mermaid keeps one global config and
// draws through a scratch element in the document; diagramRender.ts runs draws one at a time.
import mermaid from 'mermaid'
import { inksKey, type DiagramInks } from './diagramInks'
import { mermaidConfig } from './mermaidTheme'

// mermaid scopes its stylesheet and its arrowhead markers by the SVG's id.
const SVG_ID = 'bismuth-mermaid-src'
let configured = ''

export async function drawMermaid(source: string, inks: DiagramInks): Promise<string> {
    const key = inksKey(inks)
    if (configured !== key) {
        mermaid.initialize(mermaidConfig(inks) as Parameters<typeof mermaid.initialize>[0])
        configured = key
    }
    try {
        await mermaid.parse(source)
        return (await mermaid.render(SVG_ID, source)).svg
    } catch (err) {
        // A failed render can leave mermaid's scratch element behind.
        document.getElementById(`d${SVG_ID}`)?.remove()
        throw err
    }
}

/** An SVG whose ids are its own: two copies of one diagram on a page sharing an id would point
 *  their arrows at whichever copy came first (a hidden one draws none). */
export const scopeMermaid = (svg: string, serial: number): string =>
    svg.split(SVG_ID).join(`bismuth-mermaid-${serial}`)
