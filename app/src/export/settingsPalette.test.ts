import { afterEach, expect, test } from 'bun:test'
import { buildThemesFeed, parseCustomTheme } from '../../../core/src/theme/customTheme'
import { setCustomThemesFeed } from '../customThemes'
import { settingsOf } from '../settingsOfFile'
import { DEFAULT_PALETTE } from './exportTheme'
import { paletteOfSettings } from './settingsPalette'

const paletteOf = (appearance: Record<string, unknown>) => paletteOfSettings(settingsOf({ appearance }), DEFAULT_PALETTE.dark)
const useTheme = (yaml: string) => setCustomThemesFeed(buildThemesFeed([parseCustomTheme('mine', yaml)]))

afterEach(() => setCustomThemesFeed({ themes: [], invalid: [] }))

test('a theme on another cell exports its own rows and headings', () => {
    const p = paletteOf({ theme: 'blueprint' })
    expect(p.proseLeading).toBeCloseTo(24 / 12.9033, 3)
    expect(p.chrome.rowPx).toBe(16)
    expect(p.type.stepDisplayPx).toBe(29.6)
    expect(p.math).toBeDefined()
})

test('ink exports the sizes a page with no theme has', () => {
    const p = paletteOf({ theme: 'ink' })
    expect(p.proseLeading).toBeCloseTo(DEFAULT_PALETTE.dark.proseLeading, 3)
    expect(p.chrome.uiProsePx).toBeCloseTo(DEFAULT_PALETTE.dark.chrome.uiProsePx, 1)
    expect(p.type).toEqual(DEFAULT_PALETTE.dark.type)
    expect(p.math).toBeUndefined()
})

test("a custom theme's own fonts are exported, and a token of the settings wins over them", () => {
    useTheme("extends: ink\ntokens:\n  prose-font: Lora\n  ui-font-stack: Monaspace Neon\n  heading-font: Besley\n")
    const p = paletteOf({ theme: 'mine' })
    expect(p.proseFont).toContain('Lora')
    expect(p.monoFont).toContain('Monaspace Neon')
    expect(p.headingFont).toContain('Besley')
    expect(paletteOf({ theme: 'mine', tokens: { 'prose-font': 'IBM Plex Serif' } }).proseFont).toContain('IBM Plex Serif')
})

test('a broken theme file exports as ink', () => {
    useTheme('extends: nope\n')
    expect(paletteOf({ theme: 'mine' }).proseFont).toBe(paletteOf({ theme: 'ink' }).proseFont)
})

test("heading and equation sizes set by a theme or in the settings are exported", () => {
    useTheme("extends: ink\ntokens:\n  fs-h1: 40px\n  fs-h2: 30px\n")
    const own = paletteOf({ theme: 'mine' }).type
    expect([own.stepDisplayPx, own.stepTitlePx]).toEqual([40, 30])
    const set = paletteOf({ theme: 'ink', tokens: { 'fs-display': '33px', 'fw-h3': '900' } }).type
    expect([set.stepDisplayPx, set.headingWeight[2]]).toEqual([33, 900])
    expect(paletteOf({ theme: 'blueprint', tokens: { 'math-display-size': '2em' } }).math!['math-display-size']).toBe('2em')
})
