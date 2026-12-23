import { describe, expect, it } from 'bun:test'
import { storedRowsPath, withDeckColumns } from './deckSource'
import { syntheticBaseFile, type BaseConfig, type Row, type ViewConfig } from '../../../core/src/bases/types'

const row = (path: string, index?: number): Row => ({
    file: syntheticBaseFile(path),
    note: {},
    formula: {},
    index,
})

describe('storedRowsPath', () => {
    it('names the file that stores every row', () => {
        expect(storedRowsPath([row('deck.base.jsonl', 0), row('deck.base.jsonl', 1)])).toBe('deck.base.jsonl')
    })
    it('has none for notes, which carry no index', () => {
        expect(storedRowsPath([row('a.md'), row('b.md')])).toBeUndefined()
    })
    it('has none for rows of two files', () => {
        expect(storedRowsPath([row('a.md', 0), row('b.md', 1)])).toBeUndefined()
    })
    it('has none when a row is not at its own index, so a write cannot hit another card', () => {
        expect(storedRowsPath([row('a.md', 1), row('a.md', 2)])).toBeUndefined()
    })
    it('has none for an empty deck', () => {
        expect(storedRowsPath([])).toBeUndefined()
    })
})

describe('withDeckColumns', () => {
    const config = { view: { type: 'flashcards', dueField: 'mine' } } as BaseConfig
    const deck = { type: 'table', frontField: 'word', dueField: 'next', bidirectional: true } as ViewConfig

    it('fills only the columns the view does not name', () => {
        const { view } = withDeckColumns(config, deck)
        expect(view.frontField).toBe('word')
        expect(view.dueField).toBe('mine')
        expect(view.type).toBe('flashcards')
        expect(view.bidirectional).toBeUndefined()
    })
    it('leaves the config it was given alone', () => {
        withDeckColumns(config, deck)
        expect(config.view.frontField).toBeUndefined()
        expect(withDeckColumns(config, undefined)).toBe(config)
    })
})
