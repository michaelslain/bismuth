import { expect, test } from 'bun:test'
import { iconText } from './faceIcon'

test('the menu bar shows the bracketed eyes of each mood', () => {
    expect(iconText('idle')).toBe('[00]')
    expect(iconText('asleep')).toBe('[..]')
    expect(iconText('alert')).toBe('[OO]')
    expect(iconText('hurt')).toBe('[><]')
    expect(iconText('busy')).toBe('[=-]')
})
