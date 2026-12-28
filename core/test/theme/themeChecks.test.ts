import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseCustomTheme } from '../../src/theme/customTheme'
import { MONO_FONTS, PROSE_FONTS, HEADING_FONTS } from '../../src/theme/fontFamilies'
import { inkHeight } from '../../src/theme/fontMetrics'
import { checkTheme, parseRgba, weakPairs } from '../../src/theme/themeChecks'
import { THEMES, THEME_NAMES } from '../../src/theme/tokens'

const AWKWARD = readFileSync(join(import.meta.dir, 'fixtures', 'awkward.yaml'), 'utf8')

const messages = (yaml: string) => parseCustomTheme('mine', yaml).diagnostics.map(d => d.message)
const fields = (yaml: string) => parseCustomTheme('mine', yaml).diagnostics.map(d => d.field)
const theme = (tokens: string, base = 'ink') => `extends: ${base}\ntokens:\n${tokens}`

describe('built-in themes', () => {
    for (const name of THEME_NAMES) {
        it(`${name} warns about nothing`, () => {
            const resolved = { extends: name, tokens: {}, colors: THEMES[name] }
            expect(weakPairs(resolved)).toEqual([])
            expect(checkTheme(resolved)).toEqual([])
        })
    }
    it('every family a theme may name has a measured letter height', () => {
        const unmeasured = [...MONO_FONTS, ...PROSE_FONTS, ...HEADING_FONTS].filter(f => inkHeight(f) === inkHeight('no such face'))
        expect(unmeasured).toEqual([])
    })
})

describe('the awkward theme', () => {
    it('parses, takes its sizes, and warns only about its pale accent', () => {
        const p = parseCustomTheme('awkward', AWKWARD)
        expect(p.theme?.extends).toBe('blueprint')
        expect(p.theme?.colors.isLight).toBe(true)
        expect(p.diagnostics.map(d => [d.severity, d.field])).toEqual([
            ['warning', 'accent'],
            ['warning', 'on-accent'],
        ])
    })
})

describe('contrast', () => {
    it('names both tokens, the ratio, the minimum and a colour that passes', () => {
        const [message] = messages(theme("  text-muted: '#3a3c42'\n"))
        expect(message).toMatch(
            /^text-muted: low contrast on .*bg \(1\.\d\d:1, needs 4\.5:1\).*nearest text-muted that passes: '#[0-9a-f]{6}'$/,
        )
        const hex = /'(#[0-9a-f]{6})'/.exec(message!)![1]!
        expect(messages(theme(`  text-muted: '${hex}'\n`))).toEqual([])
    })
    it('works a mix out before it measures: the tinted button follows its own tokens', () => {
        const tokens = "  btn-bg-on: 'color-mix(in srgb, var(--accent) 90%, transparent)'\n"
        expect(messages(theme(tokens))[0]).toMatch(/^accent: low contrast on .*btn-bg-on over bg .*nearest btn-bg-on that passes: '#[0-9a-f]{6}'$/)
    })
    it('holds lines and marks to 3:1', () => {
        const [message] = messages(theme("  graph-0: '#2a2a2a'\n"))
        expect(message).toContain('graph-0: low contrast on graph-bg')
        expect(message).toContain('needs 3:1')
    })
    it('checks a callout word only when the theme colours it', () => {
        expect(fields(theme("  callout-note: '#202020'\n"))).toEqual(['callout-note'])
    })
    it('reads terminal text against the terminal ground', () => {
        expect(fields(theme("  term-fg: '#333333'\n"))).toEqual(['term-fg'])
    })
    it('lays a see-through colour over its ground first', () => {
        expect(fields(theme("  term-fg: 'rgba(232, 227, 214, 0.1)'\n"))).toEqual(['term-fg'])
        expect(fields(theme("  term-fg: 'hsl(44 30% 87%)'\n"))).toEqual([])
    })
    it('reads every way a token writes a plain colour', () => {
        expect(parseRgba('#abc')).toEqual([170, 187, 204, 1])
        expect(parseRgba('#aabbcc80')![3]).toBeCloseTo(0.5, 2)
        expect(parseRgba('rgb(10 20 30 / 50%)')).toEqual([10, 20, 30, 0.5])
        expect(parseRgba('hsl(0, 100%, 50%)')).toEqual([255, 0, 0, 1])
        expect(parseRgba('transparent')).toEqual([0, 0, 0, 0])
        expect(parseRgba('var(--fg)')).toBeNull()
    })
})

describe('sizes', () => {
    const cases: [what: string, base: string, field: string, broken: string, says: string, fixed: string][] = [
        ['a row shorter than its letters', 'ink', 'row-h', '  fs-ui: 20px\n  lh-tight: 1\n  h-control: 30px\n', 'too short for the letters of fs-ui', '  fs-ui: 20px\n  lh-tight: 1\n  h-control: 30px\n  row-h: 24px\n  h-row: 24px\n'],
        ['a control shorter than its letters', 'ink', 'h-control', '  h-control: 12px\n', 'use 20px', '  h-control: 20px\n'],
        ['a height between pixels', 'ink', 'h-band', '  h-band: 36.5px\n', 'not a whole number of pixels: use 37px', '  h-band: 37px\n'],
        ['spacing below 0', 'ink', 'sp-3', "  sp-3: '-4px'\n", 'use 0px', '  sp-3: 0px\n'],
        ['a line box taller than the row', 'ink', 'row-h', '  lh-tight: 1.8\n', 'use 21px', '  lh-tight: 1.8\n  row-h: 21px\n'],
        ['a title line under its letters', 'chalkboard', 'lh-h1', '  lh-h1: 20px\n', 'too short for the letters of fs-h1', '  lh-h1: 31px\n'],
        ['a table row shorter than a row', 'ink', 'h-table-row', '  h-table-row: 17px\n', 'shorter than a row', '  h-table-row: 18px\n'],
        ['prose lines that overlap', 'ink', 'prose-line-height', '  prose-line-height: 0.8\n', 'overlap at 0.8', '  prose-line-height: 1.1\n'],
    ]
    const sized = (tokens: string, base: string) =>
        parseCustomTheme('mine', theme(tokens, base)).diagnostics.filter(d => !d.message.includes('low contrast'))
    for (const [what, base, field, broken, says, fixed] of cases)
        it(`names ${what}, with a value that works`, () => {
            const found = sized(broken, base).find(d => d.field === field)
            expect(found?.message).toContain(says)
            expect(found?.severity).toBe('warning')
            expect(sized(fixed, base).map(d => d.field)).not.toContain(field)
        })
})

it('tokens that lead back to themselves are named, and never stall the check', () => {
    const three = (key: string) => `calc(var(--${key}) + var(--${key}) + var(--${key}))`
    const started = performance.now()
    const { theme, diagnostics } = parseCustomTheme(
        'loop',
        `extends: ink\ntokens:\n  row-h: '${three('code-row')}'\n  code-row: '${three('row-h')}'\n`,
    )
    expect(theme).toBeDefined()
    expect(diagnostics.filter(d => d.message.includes('leads back to')).map(d => d.field)).toEqual(['row-h', 'code-row'])
    expect(performance.now() - started).toBeLessThan(500)
})

it('a ramp of its own gives a theme its own rainbow', () => {
    const own = parseCustomTheme('own', "extends: ink\ntokens:\n  graph-0: '#ff0000'\n").theme!
    expect(own.colors.rainbow).toBeUndefined()
    expect(parseCustomTheme('same', 'extends: ink\n').theme!.colors.rainbow).toBeDefined()
})

it('a long chain of tokens is worked out once each', () => {
    const keys = ['fs-ui', 'fs-body', 'fs-title', 'fs-lead', 'fs-display', 'fs-micro', 'fs-nano', 'sp-1', 'sp-2', 'sp-3', 'sp-4', 'sp-5', 'sp-6', 'sp-8']
    const lines = keys.map((key, i) => {
        const next = `var(--${keys[i + 1]})`
        return `  ${key}: '${i === keys.length - 1 ? '1px' : `calc(${next} + ${next} + ${next})`}'`
    })
    const started = performance.now()
    parseCustomTheme('chain', `extends: ink\ntokens:\n  row-h: 'var(--fs-ui)'\n${lines.join('\n')}\n`)
    expect(performance.now() - started).toBeLessThan(500)
})

it('two row heights that only name each other are named too', () => {
    const { diagnostics } = parseCustomTheme('pair', "extends: ink\ntokens:\n  row-h: 'var(--code-row)'\n  code-row: 'var(--row-h)'\n")
    expect(diagnostics.filter(d => d.message.includes('leads back to')).map(d => d.field)).toEqual(['row-h', 'code-row'])
})
