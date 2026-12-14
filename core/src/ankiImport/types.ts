// What an Anki package holds, decoded out of its zip, SQLite and protobuf: the seam between the
// reader (package.ts), the card renderer (render.ts, htmlToMarkdown.ts) and the converter
// (convert.ts). Dates are local `YYYY-MM-DD` days; ids are Anki's own.

export type AnkiTemplate = { name: string; front: string; back: string }

export type AnkiNotetype = {
    id: number
    name: string
    kind: 'standard' | 'cloze'
    /** Field names in field order, matching `AnkiNote.fields` by position. */
    fields: string[]
    /** Templates in order, matching `AnkiCard.ord` (a cloze notetype has one). */
    templates: AnkiTemplate[]
}

export type AnkiNote = {
    id: number
    notetypeId: number
    /** Raw field HTML. */
    fields: string[]
    tags: string[]
}

export type AnkiReview = {
    /** The Anki day the review belongs to (its day starts at the collection's rollover hour). */
    day: string
    /** The button pressed; `reset` is Anki's "forget", after which the card was new again. */
    grade: 'again' | 'hard' | 'good' | 'easy' | 'reset'
}

export type AnkiCard = {
    id: number
    noteId: number
    /** The card's home deck, even while it sits in a filtered deck. */
    deckId: number
    /** Template position, or for a cloze notetype the cloze number minus one. */
    ord: number
    state: 'new' | 'learning' | 'review' | 'relearning'
    suspended: boolean
    /** Null for a new card. */
    due: string | null
    /** Whole days, at least 1 for any card that is not new; 0 for a new one. */
    interval: number
    /** Bismuth's scale (250 = 2.5); null when Anki stored none. */
    ease: number | null
    /** Anki's own FSRS state, when the collection used FSRS. */
    memory: { stability: number; difficulty: number } | null
    /** Oldest first. Cram reviews and manual date changes are left out. */
    reviews: AnkiReview[]
}

export type AnkiPackage = {
    /** Deck id to full name, levels joined with `::`. */
    decks: Map<number, string>
    notetypes: Map<number, AnkiNotetype>
    notes: Map<number, AnkiNote>
    /** New cards in Anki's study order, then the rest by id. */
    cards: AnkiCard[]
    /** File name to its bytes, decoded on demand. */
    media: Map<string, () => Uint8Array>
}
