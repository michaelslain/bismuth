// A `:not(:has(…))` selector makes WebKit (the Mac app's web view) restyle the whole page whenever an
// element its argument names is added anywhere. `.group:not(:has(svg))` in an icon button's stylesheet
// did that for every formula KaTeX drew, so each line that scrolled into a math note cost a full
// restyle (bench/webkitPanes.ts: note scroll 6.4s → 3.2s for 160 frames once it went). Write the
// rule positively instead: the default first, `:has(…)` putting the other values back.
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(import.meta.dir, '..')

/** File → why its negated `:has` stays. */
const ALLOW: Readonly<Record<string, string>> = {
    'intro/VaultIntro.module.css': 'only on the first-run intro screen, while it morphs; no editor is open',
    'intro/VaultIntro.tsx': 'the same selector, queried once when the intro morphs',
}

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) return sources(path)
        if (!/\.(css|ts|tsx)$/.test(name)) return []
        if (name.includes('.test.') || name.includes('.stories.')) return []
        return [path]
    })
}

/** Whether `src` holds a `:not(:has(` outside comments. */
function hasNegatedHas(src: string): boolean {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    return /:not\(\s*:has\(/.test(code)
}

describe('negated :has', () => {
    it('is detected in a rule and skipped in a comment', () => {
        expect(hasNegatedHas('.g:not(:has(svg)) { color: red }')).toBe(true)
        expect(hasNegatedHas('.g:not( :has(> svg)) {}')).toBe(true)
        expect(hasNegatedHas('/* was .g:not(:has(svg)) */ .g:has(svg) {}')).toBe(false)
        expect(hasNegatedHas('// .g:not(:has(svg))\n.g {}')).toBe(false)
        expect(hasNegatedHas('.g:has(svg) {} .h:not(.x) {}')).toBe(false)
    })

    it('appears in no app stylesheet or theme', () => {
        const found = sources(SRC)
            .map(path => relative(SRC, path))
            .filter(rel => !(rel in ALLOW))
            .filter(rel => hasNegatedHas(readFileSync(join(SRC, rel), 'utf8')))
        expect(found).toEqual([])
    })
})
