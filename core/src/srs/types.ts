export type CardType =
    | 'single-basic'
    | 'single-reversed'
    | 'multi-basic'
    | 'multi-reversed'
    | 'cloze'

/** `again` means the answer was forgotten. Under SM-2 it schedules exactly like `hard`. */
export type ReviewResponse = 'again' | 'hard' | 'good' | 'easy'

export const REVIEW_RESPONSES: readonly ReviewResponse[] = [
    'again',
    'hard',
    'good',
    'easy',
]

export function isReviewResponse(x: unknown): x is ReviewResponse {
    return typeof x === 'string' && REVIEW_RESPONSES.includes(x as ReviewResponse)
}

/** Per-sub-card scheduling state. A card with no entry yet is treated as new/unreviewed. */
export interface SchedulingInfo {
    due: string // "YYYY-MM-DD"
    interval: number // whole days
    ease: number // integer, e.g. 250
    /** FSRS memory state: both present, or neither (a card only SM-2 has scheduled). */
    stability?: number // days until recall falls to 90%
    difficulty?: number // 1 to 10
}

/** A card as parsed out of one block of note text. */
export interface ParsedCard {
    type: CardType
    front: string
    back: string
    clozeText?: string
    subCount: number
    scheduling: SchedulingInfo[]
    startLine: number
    endLine: number
    inlineSchedule: boolean
    scheduleLine: number
}

/** A card surfaced to the API: one entry per sub-card. */
export interface Card {
    id: string // `${notePath}::${cardIndex}::${subIndex}`
    notePath: string
    deck: string
    type: CardType
    question: string
    answer: string
    due: string | null
    interval: number
    ease: number
}

export interface Deck {
    name: string
    total: number
    due: number
}
