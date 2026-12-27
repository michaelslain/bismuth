import { expect, test } from 'bun:test'
import { inAddress, inQuote } from './address'

const at = (text: string, word: string) => inAddress(text, text.indexOf(word))

test('a word in a path, a URL, an email, a file name or a mention is in an address', () => {
    expect(at('see notes/wrold.md today', 'wrold')).toBe(true)
    expect(at('see https://exampel.com/a', 'exampel')).toBe(true)
    expect(at('write to sma@exampel.com.', 'exampel')).toBe(true)
    expect(at('open wrold.md, then stop', 'wrold')).toBe(true)
    expect(at('ask @wrold about it', 'wrold')).toBe(true)
    expect(at('recall ~wrold-plan', 'wrold')).toBe(true)
    expect(at('/recal the plan', 'recal')).toBe(true)
    expect(at('(notes/a/wrold)', 'wrold')).toBe(true)
    expect(at('read [[the wrold plan]] now', 'wrold')).toBe(true)
    expect(at('about #wrold', 'wrold')).toBe(true)
})

test('a word of prose is not', () => {
    expect(at('the wrold is round.', 'wrold')).toBe(false)
    expect(at('the wrold.', 'wrold')).toBe(false)
    expect(at('[[plan]] wrold [[map]]', 'wrold')).toBe(false)
    expect(at('[[plan wrold', 'wrold')).toBe(false)
    expect(at('teh wrold/globe is round', 'wrold')).toBe(false)
    expect(at('at the ednd.Next one', 'ednd')).toBe(false)
    expect(at('“wrold”', 'wrold')).toBe(false)
})

test('only a line that starts with > is quoted', () => {
    const text = 'one > two\n> three\nfour'
    expect(['one', 'two', 'three', 'four'].map(w => inQuote(text, text.indexOf(w)))).toEqual([false, false, true, false])
})
