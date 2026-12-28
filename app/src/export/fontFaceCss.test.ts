import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DOC_FACES, faceCss, facesFor } from './fontFaceCss'

const app = join(import.meta.dir, '..', '..')
const pkg = (p: string) => join(app, 'node_modules', p)
const PLEX = "'IBM Plex Serif', Georgia, serif"
const LORA = "'Lora Variable', Georgia, serif"
const scripts = (stack: string, html: string) => [
    ...new Set(
        facesFor(DOC_FACES, stack, html)
            // the default mono rides along with every stack
            .filter(f => f.range && f.family !== 'Chivo Mono')
            .map(f => f.file.replace(/^(ibm-plex-serif|lora)-/, '').replace(/-(\d+|wght)-\w+$/, '')),
    ),
]

test('a note embeds the files of the scripts it holds, and latin always', () => {
    expect(scripts(PLEX, '<p>plain</p>')).toEqual(['latin'])
    expect(scripts(PLEX, '<p>Группа чтения</p>')).toEqual(['cyrillic', 'latin'])
    expect(scripts(PLEX, '<p>Zażółć gęślą</p>')).toEqual(['latin-ext', 'latin'])
    expect(scripts(PLEX, '<p>bắt đầu</p>')).toContain('vietnamese')
    expect(scripts(LORA, '<p>Ж ∑</p>')).toEqual(['cyrillic', 'math', 'latin'])
})

test('a letter written as a numeric entity counts', () => {
    expect(scripts(PLEX, '<p>&#322; &#x416;</p>')).toEqual(['cyrillic', 'latin-ext', 'latin'])
})

test('each embedded script comes in every weight and style of the family', () => {
    const cyrillic = facesFor(DOC_FACES, PLEX, 'Ж').filter(f => f.file.includes('cyrillic'))
    expect(cyrillic.map(f => `${f.weight} ${f.style}`)).toEqual(
        [400, 500, 600, 700].flatMap(w => [`${w} normal`, `${w} italic`]),
    )
})

test('a script file is declared with its range, so it draws only its own letters', () => {
    const [face] = facesFor(DOC_FACES, PLEX, 'Ж')
    expect(faceCss([{ ...face!, src: 'data:x' }])).toContain(`format('woff2');unicode-range:${face!.range}}`)
    expect(faceCss([{ ...DOC_FACES[0]!, src: 'data:x' }])).not.toContain('unicode-range')
})

test('every file and range is the one the packages ship', () => {
    const css = (p: string) => readFileSync(pkg(p), 'utf8')
    const declared = new Map<string, string>()
    for (const sheet of [
        ...[400, 500, 600, 700].flatMap(w => [`@fontsource/ibm-plex-serif/${w}.css`, `@fontsource/ibm-plex-serif/${w}-italic.css`]),
        '@fontsource-variable/lora/wght.css',
        '@fontsource-variable/lora/wght-italic.css',
    ])
        for (const [, file, range] of css(sheet).matchAll(/url\(\.\/files\/([\w-]+)\.woff2\)[^}]*unicode-range: ([^;]+);/g))
            declared.set(file!, range!)
    const ours = new Map(DOC_FACES.filter(f => /^(ibm-plex-serif|lora)-/.test(f.file)).map(f => [f.file, f.range!]))
    expect([...ours].sort()).toEqual([...declared].sort())
})

// global.css declares the vendored faces for the app, DOC_FACES for an export: the same list, twice
test('an export declares every vendored face as global.css does', () => {
    const declared = [...readFileSync(join(app, 'src', 'global.css'), 'utf8').matchAll(/@font-face \{([^\n}]+)\}/g)].map(([, body]) => {
        const get = (name: string) => body!.match(new RegExp(`(?:^|; )\\s*${name}: ([^;]+);`))?.[1]?.replace(/^'(.*)'$/, m => (name === 'font-family' ? m.slice(1, -1) : m))
        const file = body!.match(/\/([\w-]+)\.woff2/)![1]!
        return [get('font-family'), get('font-style'), get('font-weight'), file, get('unicode-range'), get('size-adjust'), get('ascent-override'), get('descent-override'), get('line-gap-override'), get('font-feature-settings')]
    })
    // the package's italic stands in for the vendored monaspace cuts, which have none
    const vendored = DOC_FACES.filter(f => existsSync(join(app, 'src', 'assets', 'fonts', f.file.replace(/-(?:latin|extra|symbols2|cyrillic|greek|math|vietnamese).*$/, ''), `${f.file}.woff2`)))
    const ours = vendored.map(f => [f.family, f.style, String(f.weight), f.file, f.range, f.sizeAdjust, f.ascentOverride, f.descentOverride, f.lineGapOverride, f.features])
    expect(ours.length).toBeGreaterThan(100)
    expect(ours.map(String).sort()).toEqual(declared.map(String).sort())
})

test('a theme face ships its latin file, and another only for a letter latin lacks', () => {
    const files = (stack: string, html: string) => facesFor(DOC_FACES, stack, html).map(f => f.file)
    const chivo = (html: string) => files("'Chivo Mono', monospace", html).filter(f => f.endsWith('-400-normal'))
    expect(chivo('<p>plain text</p>')).toEqual(['chivo-mono-latin-400-normal'])
    expect(chivo('<p>Zażółć</p>')).toContain('chivo-mono-latin-ext-400-normal')
    expect(files("'Shantell Sans', 'Playpen Sans', sans-serif", 'x').filter(f => f.startsWith('playpen'))).toEqual([
        'playpen-sans-latin-300-normal',
        'playpen-sans-latin-600-normal',
    ])
    expect(files("'Anonymous Pro', monospace", 'x')).toContain('overpass-mono-latin-400-normal')
    expect(files("'Share Tech Mono', monospace", 'x')).toContain('share-tech-mono-latin-400-normal')
})

test('a latin italic stands aside where the document has letters it lacks', () => {
    const italic = (html: string) => facesFor(DOC_FACES, "'Monaspace Krypton', monospace", html).filter(f => f.family === 'Monaspace Krypton' && f.style === 'italic')
    expect(italic('<p>plain</p>')).toHaveLength(1)
    expect(italic('<p>θ</p>')).toEqual([])
})

test('the metric overrides reach the written rule', () => {
    const chivo = DOC_FACES.find(f => f.file === 'chivo-mono-latin-400-normal')!
    expect(faceCss([{ ...chivo, src: 'data:x' }])).toContain('size-adjust:103.3%;ascent-override:75.8%;descent-override:21.1%;line-gap-override:0%;')
})

test('both embedders have a file for every face', () => {
    for (const p of [join(import.meta.dir, 'docFontCss.ts'), join(app, '..', 'cli', 'src', 'docFontCss.ts')]) {
        expect(existsSync(p)).toBe(true)
        const src = readFileSync(p, 'utf8')
        expect(DOC_FACES.filter(f => !src.includes(`'${f.file}':`) || !src.includes(`/${f.file}.woff2`)).map(f => f.file)).toEqual([])
    }
})

test('a line break asks for no extra file, and a letter written by name could be in any', () => {
    const lora = (html: string) => facesFor(DOC_FACES, LORA, html).filter(f => f.family === 'Lora Variable').map(f => f.file)
    expect(lora('<p>plain</p>\n<p>text &amp; more&nbsp;</p>\n')).toEqual(lora('plain'))
    expect(lora('&alpha;')).toContain('lora-math-wght-normal')
    expect(lora('&Zcaron;')).toContain('lora-latin-ext-wght-normal')
})
