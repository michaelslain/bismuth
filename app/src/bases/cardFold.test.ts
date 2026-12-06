import { describe, expect, test } from 'bun:test'
import { cardFoldKey, isCardFolded, setCardFolded } from './cardFold'

const memStore = () => {
    const m = new Map<string, string>()
    return {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
        size: () => m.size,
    }
}

describe('cardFold', () => {
    test('a card is open until folded, and unfolding forgets it', () => {
        const s = memStore()
        const k = cardFoldKey('notes/a.md')
        expect(isCardFolded(k, s)).toBe(false)
        setCardFolded(k, true, s)
        expect(isCardFolded(k, s)).toBe(true)
        setCardFolded(k, false, s)
        expect(isCardFolded(k, s)).toBe(false)
        expect(s.size()).toBe(0)
    })

    test('rows stored in one base fold apart by title', () => {
        const s = memStore()
        setCardFolded(cardFoldKey('Roadmap.base.jsonl', 'one'), true, s)
        expect(isCardFolded(cardFoldKey('Roadmap.base.jsonl', 'one'), s)).toBe(true)
        expect(isCardFolded(cardFoldKey('Roadmap.base.jsonl', 'two'), s)).toBe(false)
    })

    test('a store that throws only loses the memory', () => {
        const bad = {
            getItem: () => {
                throw new Error('blocked')
            },
            setItem: () => {
                throw new Error('full')
            },
            removeItem: () => {},
        }
        expect(isCardFolded('k', bad)).toBe(false)
        expect(() => setCardFolded('k', true, bad)).not.toThrow()
    })
})
