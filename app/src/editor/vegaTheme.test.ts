import { expect, test } from 'bun:test'
import { DEFAULT_INKS } from './diagramInks'
import { midpoint, vegaConfig } from './vegaTheme'

test('midpoint mixes two hex colours, and leaves any other spelling alone', () => {
    expect(midpoint('#000000', '#ffffff')).toBe('#808080')
    expect(midpoint('rgb(1, 2, 3)', '#ffffff')).toBe('rgb(1, 2, 3)')
})

test('the category range is twelve different colours, the six hues first', () => {
    const { category } = vegaConfig(DEFAULT_INKS, { level: true, single: true }).range as { category: string[] }
    expect(category.slice(0, 6)).toEqual(DEFAULT_INKS.ramp)
    expect(new Set(category).size).toBe(12)
})
