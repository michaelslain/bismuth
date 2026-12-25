import { expect, it } from 'bun:test'
import { plainMix } from './plainMix'

it('works a mix of two hexes, or of one with transparent, out to a plain color', () => {
    expect(plainMix('color-mix(in srgb, #05070A 50%, #000)')).toBe('#030405')
    expect(plainMix('color-mix(in srgb, #fff 25%, #000000)')).toBe('#404040')
    expect(plainMix('color-mix(in srgb, #102030 18%, transparent)')).toBe('rgba(16,32,48,0.18)')
})
it('leaves anything else to the caller', () => {
    for (const css of ['#fff', 'color-mix(in srgb, var(--fg) 10%, #000)', 'color-mix(in oklch, #fff 10%, #000)'])
        expect(plainMix(css)).toBeNull()
})
