import { expect, test } from 'bun:test'
import { emptyDoc, parseDoc, serializeDoc } from '../../src/drawing/model'
import { mergeMethodOf, setMergeMethod } from '../../src/drawing/mergeMethod'

test('a pdf with no method of its own follows the setting', () => {
    expect(mergeMethodOf(null, 'ai')).toBe('ai')
    expect(mergeMethodOf(emptyDoc(), 'algorithm')).toBe('algorithm')
})

test('a pdf keeps its own method over the setting, both ways', () => {
    expect(mergeMethodOf(setMergeMethod(emptyDoc(), 'ai'), 'algorithm')).toBe('ai')
    expect(mergeMethodOf(setMergeMethod(emptyDoc(), 'algorithm'), 'ai')).toBe('algorithm')
})

test('an unknown method counts as none', () => {
    const d = { ...emptyDoc(), mergeMethod: 'magic' } as unknown as Parameters<typeof mergeMethodOf>[0]
    expect(mergeMethodOf(d, 'ai')).toBe('ai')
})

test('setting it never mutates, and setting it again hands the same doc back', () => {
    const d = emptyDoc()
    const on = setMergeMethod(d, 'ai')
    expect(d.mergeMethod).toBeUndefined()
    expect(setMergeMethod(on, 'ai')).toBe(on)
})

test('it survives a .draw round trip', () => {
    expect(parseDoc(serializeDoc(setMergeMethod(emptyDoc(), 'ai'))).mergeMethod).toBe('ai')
})
