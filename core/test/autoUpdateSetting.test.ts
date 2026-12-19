import { expect, test } from 'bun:test'
import { autoUpdateOn, noticeSeconds, MAX_NOTICE_SECONDS } from '../src/autoUpdateSetting'

test('left out, a downloaded copy updates by itself and a build from source does not', () => {
    for (const settings of [undefined, null, {}, { update: {} }, { update: null }, 'junk'])
        expect([autoUpdateOn(settings, true), autoUpdateOn(settings, false)]).toEqual([true, false])
})

test('a written value decides for either build', () => {
    expect(autoUpdateOn({ update: { autoUpdate: false } }, true)).toBe(false)
    expect(autoUpdateOn({ update: { autoUpdate: true } }, false)).toBe(true)
})

test('a value that is not a boolean is treated as left out', () => {
    expect(autoUpdateOn({ update: { autoUpdate: 'yes' } }, false)).toBe(false)
    expect(autoUpdateOn({ update: { autoUpdate: 0 } }, true)).toBe(true)
})

test('an apply request asks for whole seconds of notice, capped', () => {
    expect(noticeSeconds(10)).toBe(10)
    expect(noticeSeconds(2.7)).toBe(2)
    expect(noticeSeconds(1e9)).toBe(MAX_NOTICE_SECONDS)
    for (const v of [undefined, null, -3, 0, Number.NaN, Infinity, '10']) expect(noticeSeconds(v)).toBe(0)
})
