// cli/src/docFontCss.ts
//
// The headless twin of app/src/export/docFontCss.ts: the same document faces (the note prose
// face, the monos and any heading or math face) inlined as base64, but through Bun's import-attribute asset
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
import monaspaceKryptonLatin400Italic from '@fontsource/monaspace-krypton/files/monaspace-krypton-latin-400-italic.woff2' with { type: 'file' }
import monaspaceRadonLatin400Italic from '@fontsource/monaspace-radon/files/monaspace-radon-latin-400-italic.woff2' with { type: 'file' }
import chivoMonoExtra400Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-extra-400-normal.woff2' with { type: 'file' }
import chivoMonoLatinExt400Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-latin-ext-400-normal.woff2' with { type: 'file' }
import chivoMonoVietnamese400Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-vietnamese-400-normal.woff2' with { type: 'file' }
import chivoMonoLatin400Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-latin-400-normal.woff2' with { type: 'file' }
import chivoMonoExtra700Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-extra-700-normal.woff2' with { type: 'file' }
import chivoMonoLatinExt700Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-latin-ext-700-normal.woff2' with { type: 'file' }
import chivoMonoVietnamese700Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-vietnamese-700-normal.woff2' with { type: 'file' }
import chivoMonoLatin700Normal from '../../app/src/assets/fonts/chivo-mono/chivo-mono-latin-700-normal.woff2' with { type: 'file' }
import chivoMonoExtra400Italic from '../../app/src/assets/fonts/chivo-mono/chivo-mono-extra-400-italic.woff2' with { type: 'file' }
import chivoMonoLatinExt400Italic from '../../app/src/assets/fonts/chivo-mono/chivo-mono-latin-ext-400-italic.woff2' with { type: 'file' }
import chivoMonoVietnamese400Italic from '../../app/src/assets/fonts/chivo-mono/chivo-mono-vietnamese-400-italic.woff2' with { type: 'file' }
import chivoMonoLatin400Italic from '../../app/src/assets/fonts/chivo-mono/chivo-mono-latin-400-italic.woff2' with { type: 'file' }
import anonymousProExtra400Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-extra-400-normal.woff2' with { type: 'file' }
import anonymousProCyrillic400Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-cyrillic-400-normal.woff2' with { type: 'file' }
import anonymousProGreek400Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-greek-400-normal.woff2' with { type: 'file' }
import anonymousProLatinExt400Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-latin-ext-400-normal.woff2' with { type: 'file' }
import anonymousProLatin400Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-latin-400-normal.woff2' with { type: 'file' }
import anonymousProExtra700Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-extra-700-normal.woff2' with { type: 'file' }
import anonymousProCyrillic700Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-cyrillic-700-normal.woff2' with { type: 'file' }
import anonymousProGreek700Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-greek-700-normal.woff2' with { type: 'file' }
import anonymousProLatinExt700Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-latin-ext-700-normal.woff2' with { type: 'file' }
import anonymousProLatin700Normal from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-latin-700-normal.woff2' with { type: 'file' }
import anonymousProExtra400Italic from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-extra-400-italic.woff2' with { type: 'file' }
import anonymousProCyrillic400Italic from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-cyrillic-400-italic.woff2' with { type: 'file' }
import anonymousProGreek400Italic from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-greek-400-italic.woff2' with { type: 'file' }
import anonymousProLatinExt400Italic from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-latin-ext-400-italic.woff2' with { type: 'file' }
import anonymousProLatin400Italic from '../../app/src/assets/fonts/anonymous-pro/anonymous-pro-latin-400-italic.woff2' with { type: 'file' }
import overpassMonoLatin400Normal from '../../app/src/assets/fonts/overpass-mono/overpass-mono-latin-400-normal.woff2' with { type: 'file' }
import overpassMonoLatin700Normal from '../../app/src/assets/fonts/overpass-mono/overpass-mono-latin-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoExtra400Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-extra-400-normal.woff2' with { type: 'file' }
import ibmPlexMonoSymbols2400Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-symbols2-400-normal.woff2' with { type: 'file' }
import ibmPlexMonoCyrillicExt400Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-cyrillic-ext-400-normal.woff2' with { type: 'file' }
import ibmPlexMonoCyrillic400Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-cyrillic-400-normal.woff2' with { type: 'file' }
import ibmPlexMonoLatinExt400Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-latin-ext-400-normal.woff2' with { type: 'file' }
import ibmPlexMonoVietnamese400Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-vietnamese-400-normal.woff2' with { type: 'file' }
import ibmPlexMonoLatin400Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-latin-400-normal.woff2' with { type: 'file' }
import ibmPlexMonoExtra700Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-extra-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoSymbols2700Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-symbols2-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoCyrillicExt700Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-cyrillic-ext-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoCyrillic700Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-cyrillic-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoLatinExt700Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-latin-ext-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoVietnamese700Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-vietnamese-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoLatin700Normal from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-latin-700-normal.woff2' with { type: 'file' }
import ibmPlexMonoExtra400Italic from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-extra-400-italic.woff2' with { type: 'file' }
import ibmPlexMonoSymbols2400Italic from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-symbols2-400-italic.woff2' with { type: 'file' }
import ibmPlexMonoCyrillicExt400Italic from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-cyrillic-ext-400-italic.woff2' with { type: 'file' }
import ibmPlexMonoCyrillic400Italic from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-cyrillic-400-italic.woff2' with { type: 'file' }
import ibmPlexMonoLatinExt400Italic from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-latin-ext-400-italic.woff2' with { type: 'file' }
import ibmPlexMonoVietnamese400Italic from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-vietnamese-400-italic.woff2' with { type: 'file' }
import ibmPlexMonoLatin400Italic from '../../app/src/assets/fonts/ibm-plex-mono/ibm-plex-mono-latin-400-italic.woff2' with { type: 'file' }
import azeretMonoExtra400Normal from '../../app/src/assets/fonts/azeret-mono/azeret-mono-extra-400-normal.woff2' with { type: 'file' }
import azeretMonoLatinExt400Normal from '../../app/src/assets/fonts/azeret-mono/azeret-mono-latin-ext-400-normal.woff2' with { type: 'file' }
import azeretMonoLatin400Normal from '../../app/src/assets/fonts/azeret-mono/azeret-mono-latin-400-normal.woff2' with { type: 'file' }
import azeretMonoExtra700Normal from '../../app/src/assets/fonts/azeret-mono/azeret-mono-extra-700-normal.woff2' with { type: 'file' }
import azeretMonoLatinExt700Normal from '../../app/src/assets/fonts/azeret-mono/azeret-mono-latin-ext-700-normal.woff2' with { type: 'file' }
import azeretMonoLatin700Normal from '../../app/src/assets/fonts/azeret-mono/azeret-mono-latin-700-normal.woff2' with { type: 'file' }
import azeretMonoExtra400Italic from '../../app/src/assets/fonts/azeret-mono/azeret-mono-extra-400-italic.woff2' with { type: 'file' }
import azeretMonoLatinExt400Italic from '../../app/src/assets/fonts/azeret-mono/azeret-mono-latin-ext-400-italic.woff2' with { type: 'file' }
import azeretMonoLatin400Italic from '../../app/src/assets/fonts/azeret-mono/azeret-mono-latin-400-italic.woff2' with { type: 'file' }
import monaspaceKryptonExtra400Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-extra-400-normal.woff2' with { type: 'file' }
import monaspaceKryptonCyrillic400Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-cyrillic-400-normal.woff2' with { type: 'file' }
import monaspaceKryptonGreek400Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-greek-400-normal.woff2' with { type: 'file' }
import monaspaceKryptonLatin400Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-latin-400-normal.woff2' with { type: 'file' }
import monaspaceKryptonExtra500Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-extra-500-normal.woff2' with { type: 'file' }
import monaspaceKryptonCyrillic500Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-cyrillic-500-normal.woff2' with { type: 'file' }
import monaspaceKryptonGreek500Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-greek-500-normal.woff2' with { type: 'file' }
import monaspaceKryptonLatin500Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-latin-500-normal.woff2' with { type: 'file' }
import monaspaceKryptonExtra700Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-extra-700-normal.woff2' with { type: 'file' }
import monaspaceKryptonCyrillic700Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-cyrillic-700-normal.woff2' with { type: 'file' }
import monaspaceKryptonGreek700Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-greek-700-normal.woff2' with { type: 'file' }
import monaspaceKryptonLatin700Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-latin-700-normal.woff2' with { type: 'file' }
import monaspaceRadonExtra400Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-extra-400-normal.woff2' with { type: 'file' }
import monaspaceRadonCyrillic400Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-cyrillic-400-normal.woff2' with { type: 'file' }
import monaspaceRadonGreek400Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-greek-400-normal.woff2' with { type: 'file' }
import monaspaceRadonLatin400Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-latin-400-normal.woff2' with { type: 'file' }
import monaspaceRadonExtra500Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-extra-500-normal.woff2' with { type: 'file' }
import monaspaceRadonCyrillic500Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-cyrillic-500-normal.woff2' with { type: 'file' }
import monaspaceRadonGreek500Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-greek-500-normal.woff2' with { type: 'file' }
import monaspaceRadonLatin500Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-latin-500-normal.woff2' with { type: 'file' }
import monaspaceRadonExtra700Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-extra-700-normal.woff2' with { type: 'file' }
import monaspaceRadonCyrillic700Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-cyrillic-700-normal.woff2' with { type: 'file' }
import monaspaceRadonGreek700Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-greek-700-normal.woff2' with { type: 'file' }
import monaspaceRadonLatin700Normal from '../../app/src/assets/fonts/monaspace-radon/monaspace-radon-latin-700-normal.woff2' with { type: 'file' }
import brygada1918Extra400Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-extra-400-normal.woff2' with { type: 'file' }
import brygada1918CyrillicExt400Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-ext-400-normal.woff2' with { type: 'file' }
import brygada1918Cyrillic400Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-400-normal.woff2' with { type: 'file' }
import brygada1918Greek400Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-greek-400-normal.woff2' with { type: 'file' }
import brygada1918LatinExt400Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-ext-400-normal.woff2' with { type: 'file' }
import brygada1918Vietnamese400Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-vietnamese-400-normal.woff2' with { type: 'file' }
import brygada1918Latin400Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-400-normal.woff2' with { type: 'file' }
import brygada1918Extra600Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-extra-600-normal.woff2' with { type: 'file' }
import brygada1918CyrillicExt600Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-ext-600-normal.woff2' with { type: 'file' }
import brygada1918Cyrillic600Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-600-normal.woff2' with { type: 'file' }
import brygada1918Greek600Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-greek-600-normal.woff2' with { type: 'file' }
import brygada1918LatinExt600Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-ext-600-normal.woff2' with { type: 'file' }
import brygada1918Vietnamese600Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-vietnamese-600-normal.woff2' with { type: 'file' }
import brygada1918Latin600Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-600-normal.woff2' with { type: 'file' }
import brygada1918Extra700Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-extra-700-normal.woff2' with { type: 'file' }
import brygada1918CyrillicExt700Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-ext-700-normal.woff2' with { type: 'file' }
import brygada1918Cyrillic700Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-700-normal.woff2' with { type: 'file' }
import brygada1918Greek700Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-greek-700-normal.woff2' with { type: 'file' }
import brygada1918LatinExt700Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-ext-700-normal.woff2' with { type: 'file' }
import brygada1918Vietnamese700Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-vietnamese-700-normal.woff2' with { type: 'file' }
import brygada1918Latin700Normal from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-700-normal.woff2' with { type: 'file' }
import brygada1918Extra400Italic from '../../app/src/assets/fonts/brygada-1918/brygada-1918-extra-400-italic.woff2' with { type: 'file' }
import brygada1918CyrillicExt400Italic from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-ext-400-italic.woff2' with { type: 'file' }
import brygada1918Cyrillic400Italic from '../../app/src/assets/fonts/brygada-1918/brygada-1918-cyrillic-400-italic.woff2' with { type: 'file' }
import brygada1918Greek400Italic from '../../app/src/assets/fonts/brygada-1918/brygada-1918-greek-400-italic.woff2' with { type: 'file' }
import brygada1918LatinExt400Italic from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-ext-400-italic.woff2' with { type: 'file' }
import brygada1918Vietnamese400Italic from '../../app/src/assets/fonts/brygada-1918/brygada-1918-vietnamese-400-italic.woff2' with { type: 'file' }
import brygada1918Latin400Italic from '../../app/src/assets/fonts/brygada-1918/brygada-1918-latin-400-italic.woff2' with { type: 'file' }
import besleyExtra400Normal from '../../app/src/assets/fonts/besley/besley-extra-400-normal.woff2' with { type: 'file' }
import besleyLatinExt400Normal from '../../app/src/assets/fonts/besley/besley-latin-ext-400-normal.woff2' with { type: 'file' }
import besleyLatin400Normal from '../../app/src/assets/fonts/besley/besley-latin-400-normal.woff2' with { type: 'file' }
import besleyExtra600Normal from '../../app/src/assets/fonts/besley/besley-extra-600-normal.woff2' with { type: 'file' }
import besleyLatinExt600Normal from '../../app/src/assets/fonts/besley/besley-latin-ext-600-normal.woff2' with { type: 'file' }
import besleyLatin600Normal from '../../app/src/assets/fonts/besley/besley-latin-600-normal.woff2' with { type: 'file' }
import besleyExtra700Normal from '../../app/src/assets/fonts/besley/besley-extra-700-normal.woff2' with { type: 'file' }
import besleyLatinExt700Normal from '../../app/src/assets/fonts/besley/besley-latin-ext-700-normal.woff2' with { type: 'file' }
import besleyLatin700Normal from '../../app/src/assets/fonts/besley/besley-latin-700-normal.woff2' with { type: 'file' }
import besleyExtra400Italic from '../../app/src/assets/fonts/besley/besley-extra-400-italic.woff2' with { type: 'file' }
import besleyLatinExt400Italic from '../../app/src/assets/fonts/besley/besley-latin-ext-400-italic.woff2' with { type: 'file' }
import besleyLatin400Italic from '../../app/src/assets/fonts/besley/besley-latin-400-italic.woff2' with { type: 'file' }
import shantellSansExtra400Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-extra-400-normal.woff2' with { type: 'file' }
import shantellSansCyrillicExt400Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-cyrillic-ext-400-normal.woff2' with { type: 'file' }
import shantellSansCyrillic400Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-cyrillic-400-normal.woff2' with { type: 'file' }
import shantellSansLatinExt400Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-latin-ext-400-normal.woff2' with { type: 'file' }
import shantellSansVietnamese400Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-vietnamese-400-normal.woff2' with { type: 'file' }
import shantellSansLatin400Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-latin-400-normal.woff2' with { type: 'file' }
import shantellSansExtra700Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-extra-700-normal.woff2' with { type: 'file' }
import shantellSansCyrillicExt700Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-cyrillic-ext-700-normal.woff2' with { type: 'file' }
import shantellSansCyrillic700Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-cyrillic-700-normal.woff2' with { type: 'file' }
import shantellSansLatinExt700Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-latin-ext-700-normal.woff2' with { type: 'file' }
import shantellSansVietnamese700Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-vietnamese-700-normal.woff2' with { type: 'file' }
import shantellSansLatin700Normal from '../../app/src/assets/fonts/shantell-sans/shantell-sans-latin-700-normal.woff2' with { type: 'file' }
import shareTechMonoExtra400Normal from '../../app/src/assets/fonts/share-tech-mono/share-tech-mono-extra-400-normal.woff2' with { type: 'file' }
import shareTechMonoLatin400Normal from '../../app/src/assets/fonts/share-tech-mono/share-tech-mono-latin-400-normal.woff2' with { type: 'file' }
import playpenSansExtra300Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-extra-300-normal.woff2' with { type: 'file' }
import playpenSansGreek300Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-greek-300-normal.woff2' with { type: 'file' }
import playpenSansLatinExt300Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-latin-ext-300-normal.woff2' with { type: 'file' }
import playpenSansMath300Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-math-300-normal.woff2' with { type: 'file' }
import playpenSansLatin300Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-latin-300-normal.woff2' with { type: 'file' }
import playpenSansExtra600Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-extra-600-normal.woff2' with { type: 'file' }
import playpenSansGreek600Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-greek-600-normal.woff2' with { type: 'file' }
import playpenSansLatinExt600Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-latin-ext-600-normal.woff2' with { type: 'file' }
import playpenSansMath600Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-math-600-normal.woff2' with { type: 'file' }
import playpenSansLatin600Normal from '../../app/src/assets/fonts/playpen-sans/playpen-sans-latin-600-normal.woff2' with { type: 'file' }
import monaspaceKryptonExtra200Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-extra-200-normal.woff2' with { type: 'file' }
import monaspaceKryptonLatin200Normal from '../../app/src/assets/fonts/monaspace-krypton/monaspace-krypton-latin-200-normal.woff2' with { type: 'file' }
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
    'monaspace-krypton-latin-400-italic': monaspaceKryptonLatin400Italic,
    'monaspace-radon-latin-400-italic': monaspaceRadonLatin400Italic,
    'chivo-mono-extra-400-normal': chivoMonoExtra400Normal,
    'chivo-mono-latin-ext-400-normal': chivoMonoLatinExt400Normal,
    'chivo-mono-vietnamese-400-normal': chivoMonoVietnamese400Normal,
    'chivo-mono-latin-400-normal': chivoMonoLatin400Normal,
    'chivo-mono-extra-700-normal': chivoMonoExtra700Normal,
    'chivo-mono-latin-ext-700-normal': chivoMonoLatinExt700Normal,
    'chivo-mono-vietnamese-700-normal': chivoMonoVietnamese700Normal,
    'chivo-mono-latin-700-normal': chivoMonoLatin700Normal,
    'chivo-mono-extra-400-italic': chivoMonoExtra400Italic,
    'chivo-mono-latin-ext-400-italic': chivoMonoLatinExt400Italic,
    'chivo-mono-vietnamese-400-italic': chivoMonoVietnamese400Italic,
    'chivo-mono-latin-400-italic': chivoMonoLatin400Italic,
    'anonymous-pro-extra-400-normal': anonymousProExtra400Normal,
    'anonymous-pro-cyrillic-400-normal': anonymousProCyrillic400Normal,
    'anonymous-pro-greek-400-normal': anonymousProGreek400Normal,
    'anonymous-pro-latin-ext-400-normal': anonymousProLatinExt400Normal,
    'anonymous-pro-latin-400-normal': anonymousProLatin400Normal,
    'anonymous-pro-extra-700-normal': anonymousProExtra700Normal,
    'anonymous-pro-cyrillic-700-normal': anonymousProCyrillic700Normal,
    'anonymous-pro-greek-700-normal': anonymousProGreek700Normal,
    'anonymous-pro-latin-ext-700-normal': anonymousProLatinExt700Normal,
    'anonymous-pro-latin-700-normal': anonymousProLatin700Normal,
    'anonymous-pro-extra-400-italic': anonymousProExtra400Italic,
    'anonymous-pro-cyrillic-400-italic': anonymousProCyrillic400Italic,
    'anonymous-pro-greek-400-italic': anonymousProGreek400Italic,
    'anonymous-pro-latin-ext-400-italic': anonymousProLatinExt400Italic,
    'anonymous-pro-latin-400-italic': anonymousProLatin400Italic,
    'overpass-mono-latin-400-normal': overpassMonoLatin400Normal,
    'overpass-mono-latin-700-normal': overpassMonoLatin700Normal,
    'ibm-plex-mono-extra-400-normal': ibmPlexMonoExtra400Normal,
    'ibm-plex-mono-symbols2-400-normal': ibmPlexMonoSymbols2400Normal,
    'ibm-plex-mono-cyrillic-ext-400-normal': ibmPlexMonoCyrillicExt400Normal,
    'ibm-plex-mono-cyrillic-400-normal': ibmPlexMonoCyrillic400Normal,
    'ibm-plex-mono-latin-ext-400-normal': ibmPlexMonoLatinExt400Normal,
    'ibm-plex-mono-vietnamese-400-normal': ibmPlexMonoVietnamese400Normal,
    'ibm-plex-mono-latin-400-normal': ibmPlexMonoLatin400Normal,
    'ibm-plex-mono-extra-700-normal': ibmPlexMonoExtra700Normal,
    'ibm-plex-mono-symbols2-700-normal': ibmPlexMonoSymbols2700Normal,
    'ibm-plex-mono-cyrillic-ext-700-normal': ibmPlexMonoCyrillicExt700Normal,
    'ibm-plex-mono-cyrillic-700-normal': ibmPlexMonoCyrillic700Normal,
    'ibm-plex-mono-latin-ext-700-normal': ibmPlexMonoLatinExt700Normal,
    'ibm-plex-mono-vietnamese-700-normal': ibmPlexMonoVietnamese700Normal,
    'ibm-plex-mono-latin-700-normal': ibmPlexMonoLatin700Normal,
    'ibm-plex-mono-extra-400-italic': ibmPlexMonoExtra400Italic,
    'ibm-plex-mono-symbols2-400-italic': ibmPlexMonoSymbols2400Italic,
    'ibm-plex-mono-cyrillic-ext-400-italic': ibmPlexMonoCyrillicExt400Italic,
    'ibm-plex-mono-cyrillic-400-italic': ibmPlexMonoCyrillic400Italic,
    'ibm-plex-mono-latin-ext-400-italic': ibmPlexMonoLatinExt400Italic,
    'ibm-plex-mono-vietnamese-400-italic': ibmPlexMonoVietnamese400Italic,
    'ibm-plex-mono-latin-400-italic': ibmPlexMonoLatin400Italic,
    'azeret-mono-extra-400-normal': azeretMonoExtra400Normal,
    'azeret-mono-latin-ext-400-normal': azeretMonoLatinExt400Normal,
    'azeret-mono-latin-400-normal': azeretMonoLatin400Normal,
    'azeret-mono-extra-700-normal': azeretMonoExtra700Normal,
    'azeret-mono-latin-ext-700-normal': azeretMonoLatinExt700Normal,
    'azeret-mono-latin-700-normal': azeretMonoLatin700Normal,
    'azeret-mono-extra-400-italic': azeretMonoExtra400Italic,
    'azeret-mono-latin-ext-400-italic': azeretMonoLatinExt400Italic,
    'azeret-mono-latin-400-italic': azeretMonoLatin400Italic,
    'monaspace-krypton-extra-400-normal': monaspaceKryptonExtra400Normal,
    'monaspace-krypton-cyrillic-400-normal': monaspaceKryptonCyrillic400Normal,
    'monaspace-krypton-greek-400-normal': monaspaceKryptonGreek400Normal,
    'monaspace-krypton-latin-400-normal': monaspaceKryptonLatin400Normal,
    'monaspace-krypton-extra-500-normal': monaspaceKryptonExtra500Normal,
    'monaspace-krypton-cyrillic-500-normal': monaspaceKryptonCyrillic500Normal,
    'monaspace-krypton-greek-500-normal': monaspaceKryptonGreek500Normal,
    'monaspace-krypton-latin-500-normal': monaspaceKryptonLatin500Normal,
    'monaspace-krypton-extra-700-normal': monaspaceKryptonExtra700Normal,
    'monaspace-krypton-cyrillic-700-normal': monaspaceKryptonCyrillic700Normal,
    'monaspace-krypton-greek-700-normal': monaspaceKryptonGreek700Normal,
    'monaspace-krypton-latin-700-normal': monaspaceKryptonLatin700Normal,
    'monaspace-radon-extra-400-normal': monaspaceRadonExtra400Normal,
    'monaspace-radon-cyrillic-400-normal': monaspaceRadonCyrillic400Normal,
    'monaspace-radon-greek-400-normal': monaspaceRadonGreek400Normal,
    'monaspace-radon-latin-400-normal': monaspaceRadonLatin400Normal,
    'monaspace-radon-extra-500-normal': monaspaceRadonExtra500Normal,
    'monaspace-radon-cyrillic-500-normal': monaspaceRadonCyrillic500Normal,
    'monaspace-radon-greek-500-normal': monaspaceRadonGreek500Normal,
    'monaspace-radon-latin-500-normal': monaspaceRadonLatin500Normal,
    'monaspace-radon-extra-700-normal': monaspaceRadonExtra700Normal,
    'monaspace-radon-cyrillic-700-normal': monaspaceRadonCyrillic700Normal,
    'monaspace-radon-greek-700-normal': monaspaceRadonGreek700Normal,
    'monaspace-radon-latin-700-normal': monaspaceRadonLatin700Normal,
    'brygada-1918-extra-400-normal': brygada1918Extra400Normal,
    'brygada-1918-cyrillic-ext-400-normal': brygada1918CyrillicExt400Normal,
    'brygada-1918-cyrillic-400-normal': brygada1918Cyrillic400Normal,
    'brygada-1918-greek-400-normal': brygada1918Greek400Normal,
    'brygada-1918-latin-ext-400-normal': brygada1918LatinExt400Normal,
    'brygada-1918-vietnamese-400-normal': brygada1918Vietnamese400Normal,
    'brygada-1918-latin-400-normal': brygada1918Latin400Normal,
    'brygada-1918-extra-600-normal': brygada1918Extra600Normal,
    'brygada-1918-cyrillic-ext-600-normal': brygada1918CyrillicExt600Normal,
    'brygada-1918-cyrillic-600-normal': brygada1918Cyrillic600Normal,
    'brygada-1918-greek-600-normal': brygada1918Greek600Normal,
    'brygada-1918-latin-ext-600-normal': brygada1918LatinExt600Normal,
    'brygada-1918-vietnamese-600-normal': brygada1918Vietnamese600Normal,
    'brygada-1918-latin-600-normal': brygada1918Latin600Normal,
    'brygada-1918-extra-700-normal': brygada1918Extra700Normal,
    'brygada-1918-cyrillic-ext-700-normal': brygada1918CyrillicExt700Normal,
    'brygada-1918-cyrillic-700-normal': brygada1918Cyrillic700Normal,
    'brygada-1918-greek-700-normal': brygada1918Greek700Normal,
    'brygada-1918-latin-ext-700-normal': brygada1918LatinExt700Normal,
    'brygada-1918-vietnamese-700-normal': brygada1918Vietnamese700Normal,
    'brygada-1918-latin-700-normal': brygada1918Latin700Normal,
    'brygada-1918-extra-400-italic': brygada1918Extra400Italic,
    'brygada-1918-cyrillic-ext-400-italic': brygada1918CyrillicExt400Italic,
    'brygada-1918-cyrillic-400-italic': brygada1918Cyrillic400Italic,
    'brygada-1918-greek-400-italic': brygada1918Greek400Italic,
    'brygada-1918-latin-ext-400-italic': brygada1918LatinExt400Italic,
    'brygada-1918-vietnamese-400-italic': brygada1918Vietnamese400Italic,
    'brygada-1918-latin-400-italic': brygada1918Latin400Italic,
    'besley-extra-400-normal': besleyExtra400Normal,
    'besley-latin-ext-400-normal': besleyLatinExt400Normal,
    'besley-latin-400-normal': besleyLatin400Normal,
    'besley-extra-600-normal': besleyExtra600Normal,
    'besley-latin-ext-600-normal': besleyLatinExt600Normal,
    'besley-latin-600-normal': besleyLatin600Normal,
    'besley-extra-700-normal': besleyExtra700Normal,
    'besley-latin-ext-700-normal': besleyLatinExt700Normal,
    'besley-latin-700-normal': besleyLatin700Normal,
    'besley-extra-400-italic': besleyExtra400Italic,
    'besley-latin-ext-400-italic': besleyLatinExt400Italic,
    'besley-latin-400-italic': besleyLatin400Italic,
    'shantell-sans-extra-400-normal': shantellSansExtra400Normal,
    'shantell-sans-cyrillic-ext-400-normal': shantellSansCyrillicExt400Normal,
    'shantell-sans-cyrillic-400-normal': shantellSansCyrillic400Normal,
    'shantell-sans-latin-ext-400-normal': shantellSansLatinExt400Normal,
    'shantell-sans-vietnamese-400-normal': shantellSansVietnamese400Normal,
    'shantell-sans-latin-400-normal': shantellSansLatin400Normal,
    'shantell-sans-extra-700-normal': shantellSansExtra700Normal,
    'shantell-sans-cyrillic-ext-700-normal': shantellSansCyrillicExt700Normal,
    'shantell-sans-cyrillic-700-normal': shantellSansCyrillic700Normal,
    'shantell-sans-latin-ext-700-normal': shantellSansLatinExt700Normal,
    'shantell-sans-vietnamese-700-normal': shantellSansVietnamese700Normal,
    'shantell-sans-latin-700-normal': shantellSansLatin700Normal,
    'share-tech-mono-extra-400-normal': shareTechMonoExtra400Normal,
    'share-tech-mono-latin-400-normal': shareTechMonoLatin400Normal,
    'playpen-sans-extra-300-normal': playpenSansExtra300Normal,
    'playpen-sans-greek-300-normal': playpenSansGreek300Normal,
    'playpen-sans-latin-ext-300-normal': playpenSansLatinExt300Normal,
    'playpen-sans-math-300-normal': playpenSansMath300Normal,
    'playpen-sans-latin-300-normal': playpenSansLatin300Normal,
    'playpen-sans-extra-600-normal': playpenSansExtra600Normal,
    'playpen-sans-greek-600-normal': playpenSansGreek600Normal,
    'playpen-sans-latin-ext-600-normal': playpenSansLatinExt600Normal,
    'playpen-sans-math-600-normal': playpenSansMath600Normal,
    'playpen-sans-latin-600-normal': playpenSansLatin600Normal,
    'monaspace-krypton-extra-200-normal': monaspaceKryptonExtra200Normal,
    'monaspace-krypton-latin-200-normal': monaspaceKryptonLatin200Normal,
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
