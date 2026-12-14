// app/src/ankiImportModel.ts
// The words and counts of the Anki import dialog (AnkiImportModal.tsx), and where its file comes
// from. No framework imports, so they are unit-tested without a DOM.
import type { AnkiImportResult } from '../../core/src/ankiImport/run'
import { plural } from './plural'

/** An Anki package someone chose or dropped. The desktop app knows its path on disk; a browser only
 *  has its bytes, which core is handed first (`api.stageTmpFile`). */
export type AnkiSource = { name: string } & ({ path: string } | { bytes: () => Promise<ArrayBuffer> })

export const ANKI_EXTENSIONS = ['apkg', 'colpkg']

export const isAnkiPackage = (name: string): boolean =>
    ANKI_EXTENSIONS.some(ext => name.toLowerCase().endsWith(`.${ext}`))

/** A deck's name as its folder path reads, without the import folder and the file ending. */
export function deckName(path: string, into: string): string {
    const inside = path.startsWith(`${into}/`) ? path.slice(into.length + 1) : path
    return inside.replace(/\.base\.jsonl$/, '').split('/').join(' / ')
}

/** What arrives beside the cards: `45 past reviews // 6 pictures and sounds`. A package exported
 *  without its history says so, since that cannot be added later without importing again. */
export function importSummary(r: AnkiImportResult): string {
    const media = r.media.copied + r.media.reused
    return [
        r.reviews > 0 ? plural(r.reviews, 'past review') : 'no past reviews in this file',
        media > 0 ? plural(media, 'picture or sound', 'pictures and sounds') : '',
    ]
        .filter(Boolean)
        .join(' // ')
}

/** What does not arrive, one line each; none when everything does. */
export function importLosses(r: AnkiImportResult): string[] {
    const missing = r.media.missing
    const named = missing.slice(0, 3).join(', ')
    return [
        ...Object.entries(r.skipped).map(([why, n]) => `${plural(n, 'card')} left out: ${why}`),
        ...(missing.length
            ? [
                  `${plural(missing.length, 'picture or sound', 'pictures and sounds')} not in the file: ${named}${missing.length > 3 ? ', …' : ''}`,
              ]
            : []),
    ]
}

export const importedToast = (r: AnkiImportResult): string =>
    `Imported ${plural(r.cards, 'card')} in ${plural(r.decks.length, 'deck')}`
