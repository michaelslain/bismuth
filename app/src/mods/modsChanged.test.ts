import { expect, test } from 'bun:test'
import { touchesMods } from './modsChanged'

test('touchesMods', () => {
    expect(touchesMods([])).toBe(true)
    expect(touchesMods(['.settings'])).toBe(true)
    expect(touchesMods(['.mods/x/mod.json'])).toBe(true)
    expect(touchesMods(['notes/a.md'])).toBe(false)
})
