import { expect, test } from 'bun:test'
import { squiggleImage } from './squiggle'

test('the picture holds one line per stretch, in the colour of its kind', () => {
    const css = squiggleImage(
        [
            { x: 10, y: 14, width: 32.456, kind: 'spelling' },
            { x: 60, y: 34, width: 8, kind: 'grammar' },
        ],
        99.2,
        40,
    )
    expect(css).toStartWith(`url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40">`)
    expect(css).toContain('<svg x="10" y="14" width="32.46"')
    expect(css).toContain('fill="url(%23grammar)"')
    // a raw # ends a data URL
    expect(css).not.toContain('#')
})
