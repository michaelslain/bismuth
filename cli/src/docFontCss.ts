// cli/src/docFontCss.ts
//
// The headless twin of app/src/export/docFontCss.ts: the same document faces (the note prose
// serif — Libron, IBM Plex Serif or Lora Variable — and the Monaspace monos) inlined as base64, but through Bun's import-attribute asset
// embedding instead of Vite's `?inline`, because this module ships inside a `bun build --compile`
// binary that runs on a machine with no `node_modules` anywhere near it.
//
// `with { type: 'file' }` is resolved and INLINED BY THE BUNDLER at build time, not looked up on
// disk at run time — the same mechanism cli/src/katexCss.ts documents, and the same reason
// `require.resolve()` is wrong here (it bakes in an absolute path from the BUILD machine). Each
// value below is a PATH into the binary's embedded virtual filesystem, read lazily via Bun.file().
//
// The face LIST is shared with the browser build via faceCss(), so the two paths cannot drift in
// which weights they ship — only in how the bytes are obtained.
import libronRegular from '../../app/src/assets/fonts/libron/Libron-Regular.woff2' with { type: 'file' }
import libronItalic from '../../app/src/assets/fonts/libron/Libron-Italic.woff2' with { type: 'file' }
import libronBold from '../../app/src/assets/fonts/libron/Libron-Bold.woff2' with { type: 'file' }
import libronBoldItalic from '../../app/src/assets/fonts/libron/Libron-BoldItalic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt400Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-400-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic400Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-400-normal.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese400Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-400-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt400Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-400-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatin400Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt400Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-400-italic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic400Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-400-italic.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese400Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-400-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt400Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-400-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatin400Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-italic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt500Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-500-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic500Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-500-normal.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese500Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-500-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt500Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-500-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatin500Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-500-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt500Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-500-italic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic500Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-500-italic.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese500Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-500-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt500Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-500-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatin500Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-500-italic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt600Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-600-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic600Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-600-normal.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese600Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-600-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt600Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-600-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatin600Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-600-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt600Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-600-italic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic600Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-600-italic.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese600Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-600-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt600Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-600-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatin600Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-600-italic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt700Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-700-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic700Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-700-normal.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese700Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-700-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt700Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-700-normal.woff2' with { type: 'file' }
import ibmPlexSerifLatin700Normal from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-700-normal.woff2' with { type: 'file' }
import ibmPlexSerifCyrillicExt700Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-ext-700-italic.woff2' with { type: 'file' }
import ibmPlexSerifCyrillic700Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-cyrillic-700-italic.woff2' with { type: 'file' }
import ibmPlexSerifVietnamese700Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-vietnamese-700-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatinExt700Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-ext-700-italic.woff2' with { type: 'file' }
import ibmPlexSerifLatin700Italic from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-700-italic.woff2' with { type: 'file' }
import loraCyrillicExtWghtNormal from '@fontsource-variable/lora/files/lora-cyrillic-ext-wght-normal.woff2' with { type: 'file' }
import loraCyrillicWghtNormal from '@fontsource-variable/lora/files/lora-cyrillic-wght-normal.woff2' with { type: 'file' }
import loraMathWghtNormal from '@fontsource-variable/lora/files/lora-math-wght-normal.woff2' with { type: 'file' }
import loraSymbolsWghtNormal from '@fontsource-variable/lora/files/lora-symbols-wght-normal.woff2' with { type: 'file' }
import loraVietnameseWghtNormal from '@fontsource-variable/lora/files/lora-vietnamese-wght-normal.woff2' with { type: 'file' }
import loraLatinExtWghtNormal from '@fontsource-variable/lora/files/lora-latin-ext-wght-normal.woff2' with { type: 'file' }
import loraLatinWghtNormal from '@fontsource-variable/lora/files/lora-latin-wght-normal.woff2' with { type: 'file' }
import loraCyrillicExtWghtItalic from '@fontsource-variable/lora/files/lora-cyrillic-ext-wght-italic.woff2' with { type: 'file' }
import loraCyrillicWghtItalic from '@fontsource-variable/lora/files/lora-cyrillic-wght-italic.woff2' with { type: 'file' }
import loraMathWghtItalic from '@fontsource-variable/lora/files/lora-math-wght-italic.woff2' with { type: 'file' }
import loraSymbolsWghtItalic from '@fontsource-variable/lora/files/lora-symbols-wght-italic.woff2' with { type: 'file' }
import loraVietnameseWghtItalic from '@fontsource-variable/lora/files/lora-vietnamese-wght-italic.woff2' with { type: 'file' }
import loraLatinExtWghtItalic from '@fontsource-variable/lora/files/lora-latin-ext-wght-italic.woff2' with { type: 'file' }
import loraLatinWghtItalic from '@fontsource-variable/lora/files/lora-latin-wght-italic.woff2' with { type: 'file' }
import monaspaceXenonLatin400Normal from '@fontsource/monaspace-xenon/files/monaspace-xenon-latin-400-normal.woff2' with { type: 'file' }
import monaspaceXenonLatin400Italic from '@fontsource/monaspace-xenon/files/monaspace-xenon-latin-400-italic.woff2' with { type: 'file' }
import monaspaceXenonLatin500Normal from '@fontsource/monaspace-xenon/files/monaspace-xenon-latin-500-normal.woff2' with { type: 'file' }
import monaspaceXenonLatin700Normal from '@fontsource/monaspace-xenon/files/monaspace-xenon-latin-700-normal.woff2' with { type: 'file' }
import monaspaceNeonLatin400Normal from '@fontsource/monaspace-neon/files/monaspace-neon-latin-400-normal.woff2' with { type: 'file' }
import monaspaceNeonLatin400Italic from '@fontsource/monaspace-neon/files/monaspace-neon-latin-400-italic.woff2' with { type: 'file' }
import monaspaceNeonLatin500Normal from '@fontsource/monaspace-neon/files/monaspace-neon-latin-500-normal.woff2' with { type: 'file' }
import monaspaceNeonLatin700Normal from '@fontsource/monaspace-neon/files/monaspace-neon-latin-700-normal.woff2' with { type: 'file' }
import monaspaceArgonLatin400Normal from '@fontsource/monaspace-argon/files/monaspace-argon-latin-400-normal.woff2' with { type: 'file' }
import monaspaceArgonLatin400Italic from '@fontsource/monaspace-argon/files/monaspace-argon-latin-400-italic.woff2' with { type: 'file' }
import monaspaceArgonLatin500Normal from '@fontsource/monaspace-argon/files/monaspace-argon-latin-500-normal.woff2' with { type: 'file' }
import monaspaceArgonLatin700Normal from '@fontsource/monaspace-argon/files/monaspace-argon-latin-700-normal.woff2' with { type: 'file' }
import monaspaceKryptonLatin400Normal from '@fontsource/monaspace-krypton/files/monaspace-krypton-latin-400-normal.woff2' with { type: 'file' }
import monaspaceKryptonLatin400Italic from '@fontsource/monaspace-krypton/files/monaspace-krypton-latin-400-italic.woff2' with { type: 'file' }
import monaspaceKryptonLatin500Normal from '@fontsource/monaspace-krypton/files/monaspace-krypton-latin-500-normal.woff2' with { type: 'file' }
import monaspaceKryptonLatin700Normal from '@fontsource/monaspace-krypton/files/monaspace-krypton-latin-700-normal.woff2' with { type: 'file' }
import monaspaceRadonLatin400Normal from '@fontsource/monaspace-radon/files/monaspace-radon-latin-400-normal.woff2' with { type: 'file' }
import monaspaceRadonLatin400Italic from '@fontsource/monaspace-radon/files/monaspace-radon-latin-400-italic.woff2' with { type: 'file' }
import monaspaceRadonLatin500Normal from '@fontsource/monaspace-radon/files/monaspace-radon-latin-500-normal.woff2' with { type: 'file' }
import monaspaceRadonLatin700Normal from '@fontsource/monaspace-radon/files/monaspace-radon-latin-700-normal.woff2' with { type: 'file' }
import { DOC_FACES, faceCss, facesFor } from '../../app/src/export/fontFaceCss'

// The embedded file of each DOC_FACES `file`.
const PATHS: Record<string, string> = {
    'Libron-Regular': libronRegular,
    'Libron-Italic': libronItalic,
    'Libron-Bold': libronBold,
    'Libron-BoldItalic': libronBoldItalic,
    'ibm-plex-serif-cyrillic-ext-400-normal': ibmPlexSerifCyrillicExt400Normal,
    'ibm-plex-serif-cyrillic-400-normal': ibmPlexSerifCyrillic400Normal,
    'ibm-plex-serif-vietnamese-400-normal': ibmPlexSerifVietnamese400Normal,
    'ibm-plex-serif-latin-ext-400-normal': ibmPlexSerifLatinExt400Normal,
    'ibm-plex-serif-latin-400-normal': ibmPlexSerifLatin400Normal,
    'ibm-plex-serif-cyrillic-ext-400-italic': ibmPlexSerifCyrillicExt400Italic,
    'ibm-plex-serif-cyrillic-400-italic': ibmPlexSerifCyrillic400Italic,
    'ibm-plex-serif-vietnamese-400-italic': ibmPlexSerifVietnamese400Italic,
    'ibm-plex-serif-latin-ext-400-italic': ibmPlexSerifLatinExt400Italic,
    'ibm-plex-serif-latin-400-italic': ibmPlexSerifLatin400Italic,
    'ibm-plex-serif-cyrillic-ext-500-normal': ibmPlexSerifCyrillicExt500Normal,
    'ibm-plex-serif-cyrillic-500-normal': ibmPlexSerifCyrillic500Normal,
    'ibm-plex-serif-vietnamese-500-normal': ibmPlexSerifVietnamese500Normal,
    'ibm-plex-serif-latin-ext-500-normal': ibmPlexSerifLatinExt500Normal,
    'ibm-plex-serif-latin-500-normal': ibmPlexSerifLatin500Normal,
    'ibm-plex-serif-cyrillic-ext-500-italic': ibmPlexSerifCyrillicExt500Italic,
    'ibm-plex-serif-cyrillic-500-italic': ibmPlexSerifCyrillic500Italic,
    'ibm-plex-serif-vietnamese-500-italic': ibmPlexSerifVietnamese500Italic,
    'ibm-plex-serif-latin-ext-500-italic': ibmPlexSerifLatinExt500Italic,
    'ibm-plex-serif-latin-500-italic': ibmPlexSerifLatin500Italic,
    'ibm-plex-serif-cyrillic-ext-600-normal': ibmPlexSerifCyrillicExt600Normal,
    'ibm-plex-serif-cyrillic-600-normal': ibmPlexSerifCyrillic600Normal,
    'ibm-plex-serif-vietnamese-600-normal': ibmPlexSerifVietnamese600Normal,
    'ibm-plex-serif-latin-ext-600-normal': ibmPlexSerifLatinExt600Normal,
    'ibm-plex-serif-latin-600-normal': ibmPlexSerifLatin600Normal,
    'ibm-plex-serif-cyrillic-ext-600-italic': ibmPlexSerifCyrillicExt600Italic,
    'ibm-plex-serif-cyrillic-600-italic': ibmPlexSerifCyrillic600Italic,
    'ibm-plex-serif-vietnamese-600-italic': ibmPlexSerifVietnamese600Italic,
    'ibm-plex-serif-latin-ext-600-italic': ibmPlexSerifLatinExt600Italic,
    'ibm-plex-serif-latin-600-italic': ibmPlexSerifLatin600Italic,
    'ibm-plex-serif-cyrillic-ext-700-normal': ibmPlexSerifCyrillicExt700Normal,
    'ibm-plex-serif-cyrillic-700-normal': ibmPlexSerifCyrillic700Normal,
    'ibm-plex-serif-vietnamese-700-normal': ibmPlexSerifVietnamese700Normal,
    'ibm-plex-serif-latin-ext-700-normal': ibmPlexSerifLatinExt700Normal,
    'ibm-plex-serif-latin-700-normal': ibmPlexSerifLatin700Normal,
    'ibm-plex-serif-cyrillic-ext-700-italic': ibmPlexSerifCyrillicExt700Italic,
    'ibm-plex-serif-cyrillic-700-italic': ibmPlexSerifCyrillic700Italic,
    'ibm-plex-serif-vietnamese-700-italic': ibmPlexSerifVietnamese700Italic,
    'ibm-plex-serif-latin-ext-700-italic': ibmPlexSerifLatinExt700Italic,
    'ibm-plex-serif-latin-700-italic': ibmPlexSerifLatin700Italic,
    'lora-cyrillic-ext-wght-normal': loraCyrillicExtWghtNormal,
    'lora-cyrillic-wght-normal': loraCyrillicWghtNormal,
    'lora-math-wght-normal': loraMathWghtNormal,
    'lora-symbols-wght-normal': loraSymbolsWghtNormal,
    'lora-vietnamese-wght-normal': loraVietnameseWghtNormal,
    'lora-latin-ext-wght-normal': loraLatinExtWghtNormal,
    'lora-latin-wght-normal': loraLatinWghtNormal,
    'lora-cyrillic-ext-wght-italic': loraCyrillicExtWghtItalic,
    'lora-cyrillic-wght-italic': loraCyrillicWghtItalic,
    'lora-math-wght-italic': loraMathWghtItalic,
    'lora-symbols-wght-italic': loraSymbolsWghtItalic,
    'lora-vietnamese-wght-italic': loraVietnameseWghtItalic,
    'lora-latin-ext-wght-italic': loraLatinExtWghtItalic,
    'lora-latin-wght-italic': loraLatinWghtItalic,
    'monaspace-xenon-latin-400-normal': monaspaceXenonLatin400Normal,
    'monaspace-xenon-latin-400-italic': monaspaceXenonLatin400Italic,
    'monaspace-xenon-latin-500-normal': monaspaceXenonLatin500Normal,
    'monaspace-xenon-latin-700-normal': monaspaceXenonLatin700Normal,
    'monaspace-neon-latin-400-normal': monaspaceNeonLatin400Normal,
    'monaspace-neon-latin-400-italic': monaspaceNeonLatin400Italic,
    'monaspace-neon-latin-500-normal': monaspaceNeonLatin500Normal,
    'monaspace-neon-latin-700-normal': monaspaceNeonLatin700Normal,
    'monaspace-argon-latin-400-normal': monaspaceArgonLatin400Normal,
    'monaspace-argon-latin-400-italic': monaspaceArgonLatin400Italic,
    'monaspace-argon-latin-500-normal': monaspaceArgonLatin500Normal,
    'monaspace-argon-latin-700-normal': monaspaceArgonLatin700Normal,
    'monaspace-krypton-latin-400-normal': monaspaceKryptonLatin400Normal,
    'monaspace-krypton-latin-400-italic': monaspaceKryptonLatin400Italic,
    'monaspace-krypton-latin-500-normal': monaspaceKryptonLatin500Normal,
    'monaspace-krypton-latin-700-normal': monaspaceKryptonLatin700Normal,
    'monaspace-radon-latin-400-normal': monaspaceRadonLatin400Normal,
    'monaspace-radon-latin-400-italic': monaspaceRadonLatin400Italic,
    'monaspace-radon-latin-500-normal': monaspaceRadonLatin500Normal,
    'monaspace-radon-latin-700-normal': monaspaceRadonLatin700Normal,
}

const cache = new Map<string, string>()

/** The note faces as inlined `@font-face` rules: only the families `fontStack` names (and the default mono), and only
 *  the scripts `html` holds (see facesFor). Cached per set of files. */
export async function docFontInlineCss(fontStack: string, html: string): Promise<string> {
    const wanted = facesFor(DOC_FACES, fontStack, html)
    const key = wanted.map(f => f.file).join()
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    const faces = await Promise.all(
        wanted.map(async f => ({
            ...f,
            src: `data:font/woff2;base64,${Buffer.from(
                await Bun.file(PATHS[f.file]!).arrayBuffer(),
            ).toString('base64')}`,
        })),
    )
    const css = faceCss(faces)
    cache.set(key, css)
    return css
}
