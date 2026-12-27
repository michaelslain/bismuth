// app/src/export/docFontCss.ts
//
// The DOCUMENT faces — the note prose serif (Libron, IBM Plex Serif or Lora Variable, whichever the
// document's prose stack names) and the mono face (Monaspace Xenon, and the cut its mono stack names) — inlined
// as base64 `data:` URIs for export, exactly as katexCss.ts already does for the maths glyphs.
//
// WHY THIS EXISTS. The export named these families in its font stacks but shipped neither file.
// The app loads them from node_modules through Vite; a standalone exported document has no such
// resolution, and the PDF path rasterises in a headless Chrome that is equally unaware of them. So
// every export fell through the stack to the next entry — measured directly on a real export: a
// prose run painted 737.1px wide, identical to Georgia's 737.1px and nothing like the real prose
// face's width. Meanwhile KaTeX's faces WERE embedded, so a document rendered its maths in a real
// face and its prose in Georgia: two different serifs a few pixels apart, which is precisely what
// "something looks wrong" turned out to be. This module shipped the wrong family once already
// (the previous static serif, before the app's prose face moved to Lora) — exporters.test.ts proves the CURRENT
// family actually resolves (a real rendered-width measurement), not just that it's named.
//
// The faces mirror the app's own declarations one for one — global.css's vendored @font-face for
// Libron, index.tsx's @fontsource imports for the other prose serifs (Plex as static cuts; Lora as two VARIABLE files covering the whole 400-700
// weight axis — see fontFaceCss.ts's DOC_FACES comment) and its @fontsource imports for the mono.
//
// Browser build only: `?inline` is a Vite transform. Headless/bun consumers get the same
// stylesheet from cli/src/docFontCss.ts, which is why this is threaded through ExportDeps rather
// than imported directly by exporters.ts.
import { DOC_FACES, faceCss, facesFor } from './fontFaceCss'

type FontFile = () => Promise<{ default: string }>

// One loader per DOC_FACES `file`. The list is the shared half; only how the bytes arrive differs from
// cli/src/docFontCss.ts. Each is a chunk of its own, so an export reads the few files it embeds.
const FILES: Record<string, FontFile> = {
    'Libron-Regular': () => import('../assets/fonts/libron/Libron-Regular.woff2?inline'),
    'Libron-Italic': () => import('../assets/fonts/libron/Libron-Italic.woff2?inline'),
    'Libron-Bold': () => import('../assets/fonts/libron/Libron-Bold.woff2?inline'),
    'Libron-BoldItalic': () => import('../assets/fonts/libron/Libron-BoldItalic.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-400-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-400-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-400-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-400-normal.woff2?inline'),
    'ibm-plex-serif-vietnamese-400-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-400-normal.woff2?inline'),
    'ibm-plex-serif-latin-ext-400-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-400-normal.woff2?inline'),
    'ibm-plex-serif-latin-400-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-400-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-400-italic.woff2?inline'),
    'ibm-plex-serif-cyrillic-400-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-400-italic.woff2?inline'),
    'ibm-plex-serif-vietnamese-400-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-400-italic.woff2?inline'),
    'ibm-plex-serif-latin-ext-400-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-400-italic.woff2?inline'),
    'ibm-plex-serif-latin-400-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-italic.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-500-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-500-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-500-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-500-normal.woff2?inline'),
    'ibm-plex-serif-vietnamese-500-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-500-normal.woff2?inline'),
    'ibm-plex-serif-latin-ext-500-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-500-normal.woff2?inline'),
    'ibm-plex-serif-latin-500-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-500-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-500-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-500-italic.woff2?inline'),
    'ibm-plex-serif-cyrillic-500-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-500-italic.woff2?inline'),
    'ibm-plex-serif-vietnamese-500-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-500-italic.woff2?inline'),
    'ibm-plex-serif-latin-ext-500-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-500-italic.woff2?inline'),
    'ibm-plex-serif-latin-500-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-500-italic.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-600-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-600-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-600-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-600-normal.woff2?inline'),
    'ibm-plex-serif-vietnamese-600-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-600-normal.woff2?inline'),
    'ibm-plex-serif-latin-ext-600-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-600-normal.woff2?inline'),
    'ibm-plex-serif-latin-600-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-600-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-600-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-600-italic.woff2?inline'),
    'ibm-plex-serif-cyrillic-600-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-600-italic.woff2?inline'),
    'ibm-plex-serif-vietnamese-600-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-600-italic.woff2?inline'),
    'ibm-plex-serif-latin-ext-600-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-600-italic.woff2?inline'),
    'ibm-plex-serif-latin-600-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-600-italic.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-700-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-700-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-700-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-700-normal.woff2?inline'),
    'ibm-plex-serif-vietnamese-700-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-700-normal.woff2?inline'),
    'ibm-plex-serif-latin-ext-700-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-700-normal.woff2?inline'),
    'ibm-plex-serif-latin-700-normal': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-700-normal.woff2?inline'),
    'ibm-plex-serif-cyrillic-ext-700-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-700-italic.woff2?inline'),
    'ibm-plex-serif-cyrillic-700-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-700-italic.woff2?inline'),
    'ibm-plex-serif-vietnamese-700-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-700-italic.woff2?inline'),
    'ibm-plex-serif-latin-ext-700-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-700-italic.woff2?inline'),
    'ibm-plex-serif-latin-700-italic': () => import('@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-700-italic.woff2?inline'),
    'lora-cyrillic-ext-wght-normal': () => import('@fontsource-variable/lora/files/lora-cyrillic-ext-wght-normal.woff2?inline'),
    'lora-cyrillic-wght-normal': () => import('@fontsource-variable/lora/files/lora-cyrillic-wght-normal.woff2?inline'),
    'lora-math-wght-normal': () => import('@fontsource-variable/lora/files/lora-math-wght-normal.woff2?inline'),
    'lora-symbols-wght-normal': () => import('@fontsource-variable/lora/files/lora-symbols-wght-normal.woff2?inline'),
    'lora-vietnamese-wght-normal': () => import('@fontsource-variable/lora/files/lora-vietnamese-wght-normal.woff2?inline'),
    'lora-latin-ext-wght-normal': () => import('@fontsource-variable/lora/files/lora-latin-ext-wght-normal.woff2?inline'),
    'lora-latin-wght-normal': () => import('@fontsource-variable/lora/files/lora-latin-wght-normal.woff2?inline'),
    'lora-cyrillic-ext-wght-italic': () => import('@fontsource-variable/lora/files/lora-cyrillic-ext-wght-italic.woff2?inline'),
    'lora-cyrillic-wght-italic': () => import('@fontsource-variable/lora/files/lora-cyrillic-wght-italic.woff2?inline'),
    'lora-math-wght-italic': () => import('@fontsource-variable/lora/files/lora-math-wght-italic.woff2?inline'),
    'lora-symbols-wght-italic': () => import('@fontsource-variable/lora/files/lora-symbols-wght-italic.woff2?inline'),
    'lora-vietnamese-wght-italic': () => import('@fontsource-variable/lora/files/lora-vietnamese-wght-italic.woff2?inline'),
    'lora-latin-ext-wght-italic': () => import('@fontsource-variable/lora/files/lora-latin-ext-wght-italic.woff2?inline'),
    'lora-latin-wght-italic': () => import('@fontsource-variable/lora/files/lora-latin-wght-italic.woff2?inline'),
    'monaspace-xenon-latin-400-normal': () => import('@fontsource/monaspace-xenon/files/monaspace-xenon-latin-400-normal.woff2?inline'),
    'monaspace-xenon-latin-400-italic': () => import('@fontsource/monaspace-xenon/files/monaspace-xenon-latin-400-italic.woff2?inline'),
    'monaspace-xenon-latin-500-normal': () => import('@fontsource/monaspace-xenon/files/monaspace-xenon-latin-500-normal.woff2?inline'),
    'monaspace-xenon-latin-700-normal': () => import('@fontsource/monaspace-xenon/files/monaspace-xenon-latin-700-normal.woff2?inline'),
    'monaspace-neon-latin-400-normal': () => import('@fontsource/monaspace-neon/files/monaspace-neon-latin-400-normal.woff2?inline'),
    'monaspace-neon-latin-400-italic': () => import('@fontsource/monaspace-neon/files/monaspace-neon-latin-400-italic.woff2?inline'),
    'monaspace-neon-latin-500-normal': () => import('@fontsource/monaspace-neon/files/monaspace-neon-latin-500-normal.woff2?inline'),
    'monaspace-neon-latin-700-normal': () => import('@fontsource/monaspace-neon/files/monaspace-neon-latin-700-normal.woff2?inline'),
    'monaspace-argon-latin-400-normal': () => import('@fontsource/monaspace-argon/files/monaspace-argon-latin-400-normal.woff2?inline'),
    'monaspace-argon-latin-400-italic': () => import('@fontsource/monaspace-argon/files/monaspace-argon-latin-400-italic.woff2?inline'),
    'monaspace-argon-latin-500-normal': () => import('@fontsource/monaspace-argon/files/monaspace-argon-latin-500-normal.woff2?inline'),
    'monaspace-argon-latin-700-normal': () => import('@fontsource/monaspace-argon/files/monaspace-argon-latin-700-normal.woff2?inline'),
    'monaspace-krypton-latin-400-normal': () => import('@fontsource/monaspace-krypton/files/monaspace-krypton-latin-400-normal.woff2?inline'),
    'monaspace-krypton-latin-400-italic': () => import('@fontsource/monaspace-krypton/files/monaspace-krypton-latin-400-italic.woff2?inline'),
    'monaspace-krypton-latin-500-normal': () => import('@fontsource/monaspace-krypton/files/monaspace-krypton-latin-500-normal.woff2?inline'),
    'monaspace-krypton-latin-700-normal': () => import('@fontsource/monaspace-krypton/files/monaspace-krypton-latin-700-normal.woff2?inline'),
    'monaspace-radon-latin-400-normal': () => import('@fontsource/monaspace-radon/files/monaspace-radon-latin-400-normal.woff2?inline'),
    'monaspace-radon-latin-400-italic': () => import('@fontsource/monaspace-radon/files/monaspace-radon-latin-400-italic.woff2?inline'),
    'monaspace-radon-latin-500-normal': () => import('@fontsource/monaspace-radon/files/monaspace-radon-latin-500-normal.woff2?inline'),
    'monaspace-radon-latin-700-normal': () => import('@fontsource/monaspace-radon/files/monaspace-radon-latin-700-normal.woff2?inline'),
}

const cache = new Map<string, Promise<string>>()

/**
 * `@font-face` declarations for the note faces with every file inlined — safe in a standalone
 * export document with no font files alongside it, and readable by the headless Chrome the PDF
 * path rasterises in. `fontStack` is the document's prose and mono font stacks and `html` its body:
 * only the families they name are embedded (and the default mono), and only the scripts it holds (facesFor). Cached per set of files.
 */
export function docFontInlineCss(fontStack: string, html: string): Promise<string> {
    const faces = facesFor(DOC_FACES, fontStack, html)
    const key = faces.map(f => f.file).join()
    let css = cache.get(key)
    if (!css) {
        css = Promise.all(
            faces.map(async f => ({ ...f, src: (await FILES[f.file]!()).default })),
        ).then(faceCss)
        css.catch(() => cache.delete(key))
        cache.set(key, css)
    }
    return css
}
