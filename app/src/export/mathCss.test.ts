import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { THEME_LOOKS } from '../../../core/src/theme/looks'
import { FONT_STACKS } from '../settings'
import { facesNamed, DOC_FACES } from './fontFaceCss'
import { headingSizes } from './types'
import { themePalette } from './exportTheme'
import { wrapHtmlDocument } from './htmlTemplate'
import { MATH_RULES, mathCss, mathFaces } from './mathCss'

const CSS = readFileSync(join(import.meta.dir, '../global.css'), 'utf8')

describe('an export’s equations and headings', () => {
    it('sets equations by the same rules as the app', () => {
        // an export is one theme, so it needs no word on which of two themes counts
        const nearest = ":not([data-file-theme]:not([data-math='own']) *)"
        const app = [...CSS.matchAll(/^:is\(:root, \[data-file-theme\]\)\[data-math='own'\] (.+?) \{ (.+) \}$/gm)]
            .map(m => [m[1]!.replace(nearest, ''), m[2]!] as const)
            // a note's line is the editor's own
            .filter(([selector]) => !selector.startsWith('.cm-line'))
        expect(app).toEqual(MATH_RULES.map(r => [...r] as [string, string]))
    })

    it('brings a theme’s own math faces, and none for a theme without', () => {
        for (const name of ['ink', 'paper', 'cathode', 'riso'] as const) expect(themePalette(name).math).toBeUndefined()
        const blueprint = themePalette('blueprint').math!
        const chalk = themePalette('chalkboard').math!
        expect(blueprint['math-font']).toBe("'Monaspace Krypton'")
        expect(chalk['math-font']).toBe("'Shantell Sans', 'Playpen Sans'")
        for (const math of [blueprint, chalk]) {
            const families = new Set(facesNamed(DOC_FACES, mathFaces(math)).map(f => f.family))
            for (const name of mathFaces(math).split(', ')) expect(families).toContain(name.replace(/'/g, ''))
            expect(mathCss(math)).toContain(`--math-sum-font: ${math['math-sum-font']};`)
            expect(mathCss(math)).not.toMatch(/monospace|sans-serif/)
        }
    })

    it('sizes and faces the title and section as the theme does, and leaves ### in the text’s face', () => {
        const p = themePalette('blueprint')
        expect(headingSizes(p.type, 16).slice(0, 2)).toEqual([29.6, 20])
        expect(p.type.headingWeight.slice(0, 2)).toEqual([400, 400])
        expect(p.headingFont).toStartWith(FONT_STACKS['Share Tech Mono']!.split(',')[0]!)
        const html = wrapHtmlDocument('', 't', p, '', 12, false, true)
        expect(html).toContain(`h1 { font-size: 29.6px; font-weight: 400; line-height: 32px; margin: `)
        expect(html).toContain(`h2 { font-size: 20px; font-weight: 400; line-height: 24px;`)
        expect(/h1 \{[^}]*Share Tech Mono/.test(html)).toBe(true)
        expect(/h3 \{[^}]*font-family/.test(html)).toBe(false)
        expect(THEME_LOOKS.ink.sizes?.['fs-h1']).toBeUndefined()
        expect(headingSizes(themePalette('ink').type, 16).slice(0, 2)).toEqual([24, 19])
    })
})
