import { getFileAccess } from '../fileAccess'
import { readAllNotes } from '../readAllNotes'
import { parseFrontmatter } from '../frontmatter'
import { extractTags } from '../tags'
import { createError } from '../error'
import { holdNote } from '../noteWriteLock'
import { readChecked, type FileCheck } from '../noteEdits'
import { editAroundComments, tokensInBlocks } from '../noteComments'
import { parseCards, deckPathsFromTags, CLOZE_RE } from './parser'
import {
    schedule,
    formatScheduling,
    BASE_EASE,
    stripScheduling,
    trustedScheduling,
    DEFAULT_SRS,
    type SrsConfig,
} from './scheduler'
import type {
    Card,
    Deck,
    ParsedCard,
    ReviewResponse,
    SchedulingInfo,
} from './types'

/** Deck for a note: first flashcard deck path found, or null if not a flashcard note. */
function noteDeck(tags: string[]): string | null {
    const decks = deckPathsFromTags(tags)
    return decks.length ? decks[0] : null
}

/** Strip the cloze markers off a single deletion, returning its inner text. */
function strip(marker: string): string {
    return marker.slice(2, -2) // ==x==, {{x}}, **x** all have 2-char delimiters
}

/** Render the Nth cloze sub-card: question hides the Nth deletion, answer reveals all. */
function renderCloze(text: string, n: number): [string, string] {
    let i = 0
    const question = text.replace(CLOZE_RE, m =>
        i++ === n ? '[...]' : strip(m),
    )
    const answer = text.replace(CLOZE_RE, m => strip(m))
    return [question, answer]
}

/** Return [question, answer] for sub-card `sub` of a parsed card. */
function subCard(pc: ParsedCard, sub: number): [string, string] {
    if (pc.type === 'single-reversed' || pc.type === 'multi-reversed') {
        return sub === 0 ? [pc.front, pc.back] : [pc.back, pc.front]
    }
    if (pc.type === 'cloze') {
        return renderCloze(pc.clozeText ?? '', sub)
    }
    return [pc.front, pc.back]
}

/** The rendered question shown for sub-card `sub` of a parsed card. */
function subQuestion(pc: ParsedCard, sub: number): string {
    return subCard(pc, sub)[0]
}

/** Expand a ParsedCard into its sub-card Card objects. */
function toCards(
    pc: ParsedCard,
    cardIndex: number,
    notePath: string,
    deck: string,
): Card[] {
    const out: Card[] = []
    for (let sub = 0; sub < pc.subCount; sub++) {
        const sched = pc.scheduling[sub]
        const [question, answer] = subCard(pc, sub)

        out.push({
            id: `${notePath}::${cardIndex}::${sub}`,
            notePath,
            deck,
            type: pc.type,
            question,
            answer,
            due: sched ? sched.due : null,
            interval: sched ? sched.interval : 0,
            ease: sched ? sched.ease : BASE_EASE,
        })
    }
    return out
}

export async function collectCards(vault: string): Promise<Card[]> {
    const { listMarkdown } = await getFileAccess()
    const rels = await listMarkdown(vault)
    const contents = await readAllNotes(vault, rels)

    const out: Card[] = []
    for (const { rel, content: text } of contents) {
        const { data, body } = parseFrontmatter(text)
        const tags = extractTags(data, body)
        const deck = noteDeck(tags)
        if (deck === null) continue
        const parsed = parseCards(body)
        parsed.forEach((pc, idx) => out.push(...toCards(pc, idx, rel, deck)))
    }
    return out
}

/**
 * All cards parsed from a single note, regardless of due date — and regardless of whether the
 * note carries a #flashcards tag. Used for focused, per-note review (the user explicitly chose
 * this note). Deck falls back to "" when the note has no flashcard tag.
 */
export async function noteCards(
    vault: string,
    notePath: string,
): Promise<Card[]> {
    const { readNote } = await getFileAccess()
    const text = await readNote(vault, notePath)
    const { data, body } = parseFrontmatter(text)
    const deck = noteDeck(extractTags(data, body)) ?? ''
    const parsed = parseCards(body)
    const out: Card[] = []
    parsed.forEach((pc, idx) => out.push(...toCards(pc, idx, notePath, deck)))
    return out
}

/** A card is due when it was never scheduled or its due date has arrived. */
export function isDue(card: Card, today: string): boolean {
    return card.due === null || card.due <= today
}

/** Aggregate a set of cards into per-deck totals/due-counts, sorted by deck name.
 *  Pure over whatever `cards` it's given — callers decide what's in scope (e.g. the server's
 *  `GET /cards/decks` route aggregates over an already visibility-filtered set rather than
 *  calling `collectDecks`, which re-derives from its own unfiltered `collectCards` call). */
export function decksFromCards(cards: Card[], today: string): Deck[] {
    const map = new Map<string, Deck>()
    for (const c of cards) {
        const d = map.get(c.deck) ?? { name: c.deck, total: 0, due: 0 }
        d.total++
        if (isDue(c, today)) d.due++
        map.set(c.deck, d)
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export async function collectDecks(
    vault: string,
    today: string,
): Promise<Deck[]> {
    const cards = await collectCards(vault)
    return decksFromCards(cards, today)
}

export async function dueCards(
    vault: string,
    today: string,
    deck?: string,
): Promise<Card[]> {
    const cards = await collectCards(vault)
    return cards.filter(
        c => (deck === undefined || c.deck === deck) && isDue(c, today),
    )
}

/** Apply a review to one sub-card identified by `${notePath}::${cardIndex}::${subIndex}`. */
export async function applyReview(
    vault: string,
    cardId: string,
    response: ReviewResponse,
    today: string,
    expectedQuestion?: string,
    cfg: SrsConfig = DEFAULT_SRS,
    /** Asked before the card is looked up, so a refused caller is not told whether it is there. */
    check?: FileCheck,
): Promise<void> {
    // Parse from the RIGHT: the notePath may itself contain "::" (legal on macOS).
    // The last two "::"-delimited segments are subIndex then cardIndex; everything
    // before them is the notePath.
    const subSep = cardId.lastIndexOf('::')
    const cardSep = subSep < 0 ? -1 : cardId.lastIndexOf('::', subSep - 1)
    if (subSep < 0 || cardSep < 0) {
        throw createError(
            'CARD_FORMAT_ERROR',
            `invalid cardId format: ${cardId}`,
        )
    }
    const notePath = cardId.slice(0, cardSep)
    const cardIndex = Number(cardId.slice(cardSep + 2, subSep))
    const subIndex = Number(cardId.slice(subSep + 2))
    if (!Number.isFinite(cardIndex) || !Number.isFinite(subIndex)) {
        throw createError(
            'CARD_FORMAT_ERROR',
            `invalid cardId indices: ${cardId}`,
        )
    }

    // The note is read and written back under its hold, so a jot appended meanwhile is kept.
    await holdNote(vault, notePath, async () => {
        const { readNote, writeNote } = await getFileAccess()
        const text = await readChecked(() => readNote(vault, notePath), check && (text => check(notePath, text)))
        const { body } = parseFrontmatter(text)
        const head = text.slice(0, text.length - body.length)

        const pc = parseCards(body)[cardIndex]
        if (!pc)
            throw createError('CARD_NOT_FOUND', `card not found: ${cardId}`, 404)
        if (subIndex < 0 || subIndex >= pc.subCount) {
            throw createError(
                'CARD_NOT_FOUND',
                `sub-card not found: ${cardId}`,
                404,
            )
        }

        if (
            expectedQuestion !== undefined &&
            subQuestion(pc, subIndex) !== expectedQuestion
        ) {
            throw createError(
                'CARD_CONTENT_CHANGED',
                `card content changed since it was loaded: ${cardId}`,
                409,
            )
        }

        // One schedule entry per sub-card. Update the reviewed sub; keep existing siblings;
        // un-reviewed siblings get a fresh schedule mirroring this response (treated as new).
        const entries: SchedulingInfo[] = []
        for (let s = 0; s < pc.subCount; s++) {
            const prev = pc.scheduling[s] ?? null
            if (s === subIndex) entries.push(schedule(trustedScheduling(prev), response, today, cfg))
            else if (prev) entries.push(prev)
            else entries.push(schedule(null, response, today, cfg))
        }

        const newBody = rewriteCardSchedule(body, pc, formatScheduling(entries))
        await writeNote(vault, notePath, head + newBody)
    })
}

/** Replace (or insert) the SR comment for `pc` within `body`, returning the new body. */
function rewriteCardSchedule(
    body: string,
    pc: ParsedCard,
    srComment: string,
): string {
    const lines = body.split('\n')
    // A comment can put the end of a card's line on a later line of the note, and may quote a schedule
    // of its own, which is not the card's.
    const tokens = tokensInBlocks(body)
    const offset = (line: number) => lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0)
    const rewrite = (first: number, last: number, edit: (text: string) => string) => {
        const range = { from: offset(first), to: offset(last) + lines[last].length }
        lines.splice(first, last - first + 1, editAroundComments(body, edit, { range, tokens }))
    }
    if (pc.inlineSchedule) {
        rewrite(pc.startLine, pc.endLine, text => `${stripScheduling(text)} ${srComment}`)
    } else if (pc.scheduleLine >= 0 && pc.scheduleLine < pc.endLine) {
        // written inside the answer's code fence by an earlier review: it moves below the card
        lines.splice(pc.endLine + 1, 0, srComment)
        const rest = stripScheduling(lines[pc.scheduleLine]).replace(/^ /, '')
        lines.splice(pc.scheduleLine, 1, ...(rest.trim() ? [rest] : []))
    } else if (pc.scheduleLine >= 0) {
        // the whole of a comment that ends or starts on the schedule's line, so nothing lands inside it
        let first = pc.scheduleLine
        while (tokens.some(c => c.from < offset(first) && c.to > offset(first))) first--
        let last = pc.scheduleLine
        while (tokens.some(c => c.from < offset(last + 1) && c.to >= offset(last + 1))) last++
        rewrite(first, last, text => `${srComment} ${stripScheduling(text).trim()}`.trimEnd())
    } else {
        lines.splice(pc.endLine + 1, 0, srComment)
    }
    return lines.join('\n')
}
