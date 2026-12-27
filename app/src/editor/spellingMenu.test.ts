import { expect, test } from 'bun:test'
import type { TextMark } from './harper'
import { spellingMenuItems, type SpellingMenuHost } from './spellingMenu'

const mark = (over: Partial<TextMark> = {}): TextMark => ({
    from: 0,
    to: 5,
    flagged: 'wrold',
    spelling: true,
    message: '',
    fixes: [{ name: '→ world', replacement: 'world' }],
    ...over,
})

const host = (selected = '') => {
    const did: string[] = []
    const h: SpellingMenuHost = {
        fix: text => did.push(`fix ${text}`),
        selected: () => selected,
        insert: text => did.push(`insert ${text}`),
        focus: () => did.push('focus'),
    }
    return { h, did }
}

test('a fix goes to the field once it has the focus back', () => {
    const { h, did } = host()
    spellingMenuItems(mark(), h)[0]!.onSelect()
    expect(did).toEqual(['focus', 'fix world'])
})

test('an empty replacement is a fix too, and a row that only runs leaves the text', () => {
    const { h, did } = host()
    let ran = 0
    const items = spellingMenuItems(
        mark({ fixes: [{ name: 'Remove', replacement: '' }, { name: 'Ignore', run: () => ran++ }] }),
        h,
    )
    items[0]!.onSelect()
    items[1]!.onSelect()
    expect(did).toEqual(['focus', 'fix ', 'focus'])
    expect(ran).toBe(1)
})

test('copy and cut need a selection', () => {
    const off = (selected: string) =>
        spellingMenuItems(mark(), host(selected).h)
            .filter(i => i.disabled)
            .map(i => i.label)
    expect(off('')).toEqual(['Copy', 'Cut'])
    expect(off('some words')).toEqual([])
})
