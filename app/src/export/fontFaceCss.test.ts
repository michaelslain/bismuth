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
            .filter(f => f.range)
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
    const ours = new Map(DOC_FACES.filter(f => f.range).map(f => [f.file, f.range!]))
    expect([...ours].sort()).toEqual([...declared].sort())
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
