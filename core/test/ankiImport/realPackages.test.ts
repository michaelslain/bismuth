// Packages written by Anki 26.11 itself (invented cards), with what Anki said about each card in
// the matching .json. Day expectations use the collection's stored creation offset, so they do
// not depend on the machine's time zone.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { readAnkiPackage } from '../../src/ankiImport/package'

const dir = `${import.meta.dir}/fixtures`
const load = (name: string) => new Uint8Array(readFileSync(`${dir}/${name}`))
const truth = (name: string) => JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'))

const cases = [
    ['sm2-latest.apkg', 'sm2.json'],
    ['sm2-legacy.apkg', 'sm2.json'],
    ['fsrs-latest.apkg', 'fsrs.json'],
]

describe.each(cases)('real package %s', (apkg: string, json: string) => {
    const pkg = readAnkiPackage(load(apkg))
    const want = truth(json)

    test('every card is read, with Anki\'s own state, due day, interval and ease', () => {
        expect(pkg.cards).toHaveLength(want.cards.length)
        const by = new Map(pkg.cards.map(c => [c.id, c]))
        for (const w of want.cards) {
            const c = by.get(w.id)!
            expect(c).toBeDefined()
            expect(pkg.decks.get(c.deckId)).toBe(w.deck)
            expect(c.state).toBe(w.state)
            expect(c.suspended).toBe(w.suspended)
            expect(c.due).toBe(w.due)
            expect(c.interval).toBe(w.interval)
            expect(c.ease).toBe(w.ease)
            expect([...pkg.notes.get(c.noteId)!.tags].sort()).toEqual(w.tags)
        }
    })

    test('memory state matches the FSRS values Anki stored', () => {
        const by = new Map(pkg.cards.map(c => [c.id, c]))
        for (const w of want.cards) {
            const m = by.get(w.id)!.memory
            if (!w.memory) expect(m).toBeNull()
            else {
                expect(m!.stability).toBeCloseTo(w.memory[0], 3)
                expect(m!.difficulty).toBeCloseTo(w.memory[1], 3)
            }
        }
    })

    test('reviews come back oldest first on the right Anki days', () => {
        const by = new Map(pkg.cards.map(c => [c.id, c]))
        let total = 0
        for (const w of want.cards) {
            expect(by.get(w.id)!.reviews).toEqual(w.reviews)
            total += w.reviews.length
        }
        expect(total).toBeGreaterThanOrEqual(9)
    })

    test('the stub note is not read and media names keep their spaces', () => {
        expect([...pkg.notes.values()].some(n => n.fields[0].includes('Please update'))).toBe(false)
        expect([...pkg.media.keys()].some(k => k.includes(' '))).toBe(true)
        for (const get of pkg.media.values()) expect(get().length).toBeGreaterThan(0)
    })
})
