import { expect, test } from 'bun:test'
import { deckName, importedToast, importLosses, importSummary, isAnkiPackage } from './ankiImportModel'
import type { AnkiImportResult } from '../../core/src/ankiImport/run'

const result = (over: Partial<AnkiImportResult> = {}): AnkiImportResult => ({
    into: 'Anki',
    decks: [{ path: 'Anki/Spanish/Verbs.base.jsonl', cards: 5, due: 1 }],
    cards: 5,
    reviews: 14,
    media: { copied: 2, reused: 1, missing: [] },
    skipped: {},
    ...over,
})

test('only Anki packages are taken, whatever their case', () => {
    expect(['a.apkg', 'B.COLPKG', 'a.apkg.txt', 'apkg', 'a.png'].map(isAnkiPackage)).toEqual([true, true, false, false, false])
})

test('a deck reads as its path inside the import folder', () => {
    expect(deckName('Anki/Spanish/Verbs.base.jsonl', 'Anki')).toBe('Spanish / Verbs')
    expect(deckName('Cards/Anki/Math.base.jsonl', 'Cards/Anki')).toBe('Math')
})

test('the summary counts media already in the vault, and says when no history came', () => {
    expect(importSummary(result())).toBe('14 past reviews // 3 pictures and sounds')
    expect(importSummary(result({ reviews: 0, media: { copied: 0, reused: 0, missing: [] } }))).toBe(
        'no past reviews in this file',
    )
})

test('losses name each reason and at most three files', () => {
    expect(importLosses(result())).toEqual([])
    expect(
        importLosses(
            result({ skipped: { 'empty front': 2 }, media: { copied: 0, reused: 0, missing: ['a.png', 'b.png', 'c.png', 'd.png'] } }),
        ),
    ).toEqual(['2 cards left out: empty front', '4 pictures and sounds not in the file: a.png, b.png, c.png, …'])
    expect(importedToast(result())).toBe('Imported 5 cards in 1 deck')
})
