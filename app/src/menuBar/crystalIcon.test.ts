import { expect, test } from 'bun:test'
import { iconBox } from './crystalIcon'

test('the icon fills a square tray cell and leaves room above and below in the Mac menu bar', () => {
    expect(iconBox(true)).toEqual({ width: 32, height: 32 })
    expect(iconBox(false)).toEqual({ width: 32, height: 36 })
})
