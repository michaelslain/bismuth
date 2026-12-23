// Where a flashcards view's cards are stored when they are not its own rows: a view over another
// base writes a review into the base file that holds the card.
import type { BaseConfig, Row, ViewConfig } from '../../../core/src/bases/types'
import { canWriteStoredRow } from './taskWrite'

/** The one base file whose stored rows `rows` are, or undefined when they are not one file's whole
 *  row list in file order (notes, task lines, a mix). The review queue names a card by its place in
 *  `rows`, so a write is only safe when that place is also the row's index in the file. */
export function storedRowsPath(rows: Row[]): string | undefined {
    const path = rows[0]?.file.path
    if (!path) return undefined
    return rows.every((r, i) => canWriteStoredRow(r) && r.index === i && r.file.path === path)
        ? path
        : undefined
}

const DECK_COLUMNS = ['frontField', 'backField', 'dueField', 'easeField', 'intervalField'] as const

/** `config` with each card column it does not name taken from the deck's own view, so a view of a
 *  deck with renamed columns reads and writes the schedule the deck already keeps. */
export function withDeckColumns(config: BaseConfig, deck: ViewConfig | undefined): BaseConfig {
    if (!deck) return config
    const view = { ...config.view }
    for (const key of DECK_COLUMNS) view[key] ??= deck[key]
    return { ...config, view }
}
