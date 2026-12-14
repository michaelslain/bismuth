// Turn a decoded Anki package into Bismuth flashcard bases: one base per deck that has cards, the
// deck's levels as folders. Pure: no I/O, no node:*. The caller (cli/src/ankiImport.ts) decides
// where media lands through `mediaPath` and does every write.
import { formatReviewLog, replayReviews, type LoggedReview } from '../srs/reviewLog'
import { memoryColumns } from '../srs/memoryColumns'
import { round4 } from '../srs/scheduler'
import { serializeBaseJsonl } from '../bases/baseFile'
import { ankiHtmlToMarkdown } from './htmlToMarkdown'
import { renderAnkiCard } from './render'
import type { AnkiCard, AnkiPackage } from './types'

export type ConvertedBase = {
    /** Relative to the import folder, `/`-separated, e.g. `Spanish/Verbs.base.jsonl`. */
    path: string
    rows: Record<string, unknown>[]
    /** The deck's name as Anki wrote it, `::` between levels. */
    deck: string
    suspended: boolean
}

export type ConvertedPackage = {
    bases: ConvertedBase[]
    skipped: Record<string, number>
    /** Media file names a written card uses and the package holds. */
    mediaUsed: string[]
    /** Media file names a written card uses and the package lacks. */
    mediaMissing: string[]
    cards: number
    reviews: number
}

export const BASE_CONFIG = { type: 'base', view: 'flashcards' }
const BASE_EXT = '.base.jsonl'
const MAX_NAME_BYTES = 100

/** How a file system that folds case and Unicode form (APFS) tells two names apart: names with the
 * same key are one file. Use it for every set of names that must not collide. */
export const nameKey = (s: string): string =>
    s.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC')

const byteLength = (s: string): number => new TextEncoder().encode(s).length

/** Cut `s` to at most `max` UTF-8 bytes without splitting a character. */
function cutBytes(s: string, max: number): string {
    let out = ''
    let n = 0
    for (const ch of s) {
        const b = byteLength(ch)
        if (n + b > max) break
        out += ch
        n += b
    }
    return out
}

/**
 * A name from a stranger's file, made safe as one path level: no separators, control characters,
 * characters that break a `![[…]]` embed or a wikilink (`[ ] | # ^`), no leading dot, never empty
 * and never longer than 100 bytes. The extension, when there is one, survives the cut.
 */
export function cleanName(raw: string, fallback = '_'): string {
    const s = raw
        .normalize('NFC')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
        .replace(/[\\/:*?"<>|[\]#^]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[.\s]+/, '')
        .replace(/[.\s]+$/, '')
    if (s === '') return fallback
    if (byteLength(s) <= MAX_NAME_BYTES) return s
    const dot = s.lastIndexOf('.')
    const ext = dot > 0 && byteLength(s.slice(dot)) <= 12 ? s.slice(dot) : ''
    const stem = cutBytes(
        ext ? s.slice(0, dot) : s,
        MAX_NAME_BYTES - byteLength(ext),
    ).trimEnd()
    return (stem === '' ? fallback : stem) + ext
}

/** `a b.png` -> `a b 2.png`: a numbered sibling of a taken name. */
export function numbered(name: string, n: number): string {
    const dot = name.lastIndexOf('.')
    return dot > 0
        ? `${name.slice(0, dot)} ${n}${name.slice(dot)}`
        : `${name} ${n}`
}

type Group = { base: ConvertedBase; cards: AnkiCard[] }

/**
 * Convert every card the package holds. `mediaPath` maps a media file name to the vault path an
 * embed should carry, or null when the package lacks the file; it is called only for media a
 * written card uses. `reserve` claims a base path (relative to the import folder) in the caller's
 * own set of taken names, returning false when something else already holds it, so a base and a
 * media file that land in one folder never share a name.
 */
export function convertAnkiPackage(
    pkg: AnkiPackage,
    opts: {
        mediaPath: (name: string) => string | null
        reserve?: (path: string) => boolean
    },
): ConvertedPackage {
    const skipped: Record<string, number> = {}
    const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1)
    const usedMedia = new Set<string>()
    const missingMedia = new Set<string>()
    const media = (name: string): string | null => {
        const p = opts.mediaPath(name)
        if (p === null) missingMedia.add(name)
        else usedMedia.add(name)
        return p
    }

    // Folder casing: the first spelling of a folder wins, so two decks that differ only in case
    // share one folder instead of two names for one directory.
    const folders = new Map<string, string>()
    const takenFiles = new Set<string>()
    const groups = new Map<string, Group>()

    const folderPath = (levels: string[]): string => {
        let path = ''
        for (const level of levels) {
            const key = `${path}/${level}`.split('/').map(nameKey).join('/')
            let name = folders.get(key)
            if (!name) {
                name = level
                folders.set(key, name)
            }
            path = path ? `${path}/${name}` : name
        }
        return path
    }
    const claimFile = (folder: string, stem: string): string => {
        for (let n = 1; ; n++) {
            const file = n === 1 ? stem : numbered(stem, n)
            const path = (folder ? `${folder}/` : '') + file + BASE_EXT
            const key = nameKey(path)
            if (!takenFiles.has(key) && (opts.reserve?.(path) ?? true)) {
                takenFiles.add(key)
                return path
            }
        }
    }

    const groupFor = (deckId: number, suspended: boolean): Group | null => {
        const deck = pkg.decks.get(deckId)
        if (deck === undefined) return null
        const key = `${deckId}:${suspended}`
        let g = groups.get(key)
        if (g) return g
        const levels = deck.split('::').map(l => cleanName(l, 'deck'))
        const stem = levels.pop()!
        const folder = folderPath(levels)
        const fileStem = suspended
            ? `${cutBytes(stem, MAX_NAME_BYTES - 12)} (suspended)`
            : stem
        g = {
            base: {
                path: claimFile(folder, fileStem),
                rows: [],
                deck,
                suspended,
            },
            cards: [],
        }
        groups.set(key, g)
        return g
    }

    let cards = 0
    let reviews = 0
    for (const card of pkg.cards) {
        const note = pkg.notes.get(card.noteId)
        const notetype = note ? pkg.notetypes.get(note.notetypeId) : undefined
        const deck = pkg.decks.get(card.deckId)
        if (!note || !notetype || deck === undefined) {
            skip('card without its note or deck')
            continue
        }
        let front: string
        let back: string
        try {
            const rendered = renderAnkiCard({ notetype, note, ord: card.ord, deck })
            if ('skip' in rendered) {
                skip(rendered.skip)
                continue
            }
            front = ankiHtmlToMarkdown(rendered.front, media)
            if (front.trim() === '') {
                skip('empty front')
                continue
            }
            back = ankiHtmlToMarkdown(rendered.back, media)
        } catch {
            skip('could not be converted')
            continue
        }
        const group = groupFor(card.deckId, card.suspended)!
        group.base.rows.push(row(card, note.tags, front, back))
        cards++
        reviews += card.reviews.length
    }

    return {
        bases: [...groups.values()].map(g => g.base),
        skipped,
        mediaUsed: [...usedMedia],
        mediaMissing: [...missingMedia],
        cards,
        reviews,
    }
}

function row(
    card: AnkiCard,
    tags: string[],
    front: string,
    back: string,
): Record<string, unknown> {
    const r: Record<string, unknown> = { front, back }
    if (card.state !== 'new') {
        const cols = memoryColumns('due')
        const log: LoggedReview[] = card.reviews.map(x => ({
            day: x.day,
            grade: x.grade,
        }))
        const memory = card.memory ?? replayReviews(log)
        if (card.due !== null) r.due = card.due
        r.interval = card.interval
        r.ease = card.ease ?? 250
        if (memory) {
            r[cols.stability] = round4(memory.stability)
            r[cols.difficulty] = round4(memory.difficulty)
        }
        if (log.length > 0) r[cols.reviews] = formatReviewLog(log)
    }
    if (tags.length > 0) r.tags = tags
    return r
}

/** A base file's text: the flashcards config line, then one row per line. */
export function serializeConvertedBase(base: ConvertedBase): string {
    return serializeBaseJsonl({ ...BASE_CONFIG }, base.rows)
}
