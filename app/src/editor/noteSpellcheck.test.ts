import { describe, expect, test } from 'bun:test'
import {
    noteSpellcheck,
    spellingOn,
    spellcheckKeyChange,
} from './noteSpellcheck'

const apply = (doc: string, c: { from: number; to: number; insert: string }) =>
    doc.slice(0, c.from) + c.insert + doc.slice(c.to)

describe('noteSpellcheck', () => {
    test('reads a boolean key', () => {
        expect(noteSpellcheck('---\nspellcheck: false\n---\nhi')).toBe(false)
        expect(noteSpellcheck('---\nspellcheck: true\n---\nhi')).toBe(true)
    })
    test('absent, non-boolean or no frontmatter is undefined', () => {
        expect(noteSpellcheck('---\ntags: [a]\n---\nhi')).toBeUndefined()
        expect(noteSpellcheck('---\nspellcheck: "no"\n---\nhi')).toBeUndefined()
        expect(noteSpellcheck('plain note')).toBeUndefined()
        expect(noteSpellcheck('---\n: : bad\n---\nhi')).toBeUndefined()
    })
})

describe('spellingOn', () => {
    test('the note key wins over the vault setting both ways', () => {
        expect(spellingOn('---\nspellcheck: false\n---\n', true)).toBe(false)
        expect(spellingOn('---\nspellcheck: true\n---\n', false)).toBe(true)
    })
    test('no key follows the vault setting', () => {
        expect(spellingOn('hello', true)).toBe(true)
        expect(spellingOn('hello', false)).toBe(false)
    })
})

describe('spellcheckKeyChange', () => {
    test('adds the key to existing frontmatter, keeping other keys and the body', () => {
        const doc = '---\ntags: [a, b]\n---\n\nBody teh text\n'
        const c = spellcheckKeyChange(doc, false)!
        const out = apply(doc, c)
        expect(out).toBe('---\ntags: [a, b]\nspellcheck: false\n---\n\nBody teh text\n')
        expect(noteSpellcheck(out)).toBe(false)
        expect(c.from).toBeGreaterThan(0)
    })
    test('creates a frontmatter block when the note has none', () => {
        const doc = 'Body teh text\n'
        const out = apply(doc, spellcheckKeyChange(doc, false)!)
        expect(out).toBe('---\nspellcheck: false\n---\nBody teh text\n')
    })
    test('flips an existing value and is null when already set', () => {
        const doc = '---\nspellcheck: true\n---\nx'
        expect(apply(doc, spellcheckKeyChange(doc, false)!)).toBe(
            '---\nspellcheck: false\n---\nx',
        )
        expect(spellcheckKeyChange('---\nspellcheck: false\n---\nx', false)).toBeNull()
    })
})

test('spellcheckKeyChange changes nothing on frontmatter that does not parse', () => {
    expect(spellcheckKeyChange('---\ntitle: a: b\n---\nBody\n', false)).toBeNull()
})
