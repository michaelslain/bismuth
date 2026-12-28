import { expect, test } from 'bun:test'
import { GROUP_PALETTE, autoGroupColor, claimedSlots } from './groupHue'
import { swatchKey } from '../ui/palette'
import { THEMES, THEME_NAMES } from '../../../core/src/theme/tokens'

test('the first five groups have five hues, in every theme', () => {
    expect(new Set(GROUP_PALETTE.map(swatchKey)).size).toBe(5)
    for (const name of THEME_NAMES) expect(new Set(THEMES[name].accentPalette).size).toBe(GROUP_PALETTE.length)
})

test('status groups to do, doing, done and abandoned wear different hues', () => {
    const hues = ['todo', 'doing', 'done', 'abandoned'].map(k => swatchKey(autoGroupColor(k)))
    expect(new Set(hues).size).toBe(4)
})

test('a stored teal claims the green slot, so no auto group takes it', () => {
    const claimed = claimedSlots(['a'], { a: 'teal' })
    expect([...claimed]).toEqual([4])
    for (const key of ['b', 'c', 'd', 'e', 'f', 'g']) expect(swatchKey(autoGroupColor(key, claimed))).not.toBe('var(--green)')
})
