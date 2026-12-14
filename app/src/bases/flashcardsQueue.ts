// app/src/bases/flashcardsQueue.ts
// Pure review-queue logic for the flashcards view, split out from the component so
// it can be unit-tested headlessly without importing FlashcardsView (which pulls in
// Solid client-only code).
import type { Row } from '../../../core/src/bases/types'

/** A card's review direction. "rev" only appears for bidirectional decks. */
export type CardDir = 'fwd' | 'rev'

// A queue entry: the row, its stable row `index`, the direction being reviewed, and
// the due column that governs THIS direction's schedule. A bidirectional row yields
// two entries (fwd + rev) sharing one `index` but with distinct `dir` / `dueField`.
export type QueueItem = {
    r: Row
    index: number
    dir: CardDir
    dueField: string
}

/** Companion column for a forward field's reverse schedule: "due" -> "dueBack". */
export function backField(field: string): string {
    return field + 'Back'
}

/**
 * A queue item's stable identity within a session: its row `index` plus review
 * `dir`. A bidirectional row's forward and reverse entries get distinct keys, so
 * each direction is mastered (see cram-until-easy below) independently. Used to
 * track which cards have been retired from the cram pool.
 */
export function itemKey(it: QueueItem): string {
    return `${it.index}:${it.dir}`
}

/**
 * Build the review queue from the base's rows.
 * - cram mode: ALL cards, order preserved (scheduling never changes).
 * - normal mode: only cards due today or earlier (null / empty / <= today).
 *
 * Each item keeps the card's stable row `index` so callers can track a card by
 * identity rather than its (mutable) position within the queue. When `bidirectional`
 * is set, every row contributes a forward (front→back) entry AND a reverse
 * (back→front) entry, each filtered by its OWN due column so the two directions
 * surface and schedule independently.
 */
export function buildQueue(
    rows: Row[],
    dueField: string,
    today: string,
    cram: boolean,
    bidirectional = false,
): QueueItem[] {
    const backDue = backField(dueField)
    const all: QueueItem[] = []
    rows.forEach((r, index) => {
        all.push({ r, index, dir: 'fwd', dueField })
        if (bidirectional) all.push({ r, index, dir: 'rev', dueField: backDue })
    })
    if (cram) return all
    return all.filter(it => {
        const d = it.r.note[it.dueField]
        return d == null || d === '' || String(d) <= today
    })
}

/**
 * The queue in a shuffled order: each item sorted by a hash of `seed` and its `itemKey`. A hash
 * rather than a Fisher-Yates pass over the array, so the order is a property of each CARD, not of
 * the array it sits in: when a graded card leaves a persisted review's due queue, the cards left
 * keep their relative order instead of being re-dealt, and the same seed after a tab switch deals
 * the same order. A new seed (shuffle turned on, a restart, a cram toggle) deals a fresh one.
 */
export function shuffleQueue(queue: QueueItem[], seed: number): QueueItem[] {
    const keyed = queue.map(it => ({ it, h: hashKey(seed, itemKey(it)) }))
    keyed.sort((a, b) => a.h - b.h || a.it.index - b.it.index)
    return keyed.map(k => k.it)
}

/** A fresh shuffle seed: a 32-bit unsigned integer. */
export function newShuffleSeed(): number {
    return Math.floor(Math.random() * 0x100000000)
}

// FNV-1a over the seed and key, finished with a murmur-style mix so neighbouring keys ("3:fwd",
// "4:fwd") land far apart.
function hashKey(seed: number, key: string): number {
    let h = (0x811c9dc5 ^ seed) >>> 0
    for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
    }
    h ^= h >>> 16
    h = Math.imul(h, 0x85ebca6b)
    h ^= h >>> 13
    h = Math.imul(h, 0xc2b2ae35)
    h ^= h >>> 16
    return h >>> 0
}

/**
 * The session's fixed progress denominator — the number the header shows the
 * graded count OUT OF. Captured ONCE at session start (see FlashcardsView) and
 * then frozen, so nothing that happens DURING review can move it. This is the fix
 * for the reported "total card count changes between cram mode and normal studying,
 * and sometimes the card count goes up randomly".
 *
 * Semantics (deterministic for a given deck + mode):
 * - cram: EVERY card in the deck. The cram queue never changes membership (cram
 *   writes no scheduling and triggers no refetch), so the total is just `queueLen`
 *   and is independent of how many have been graded.
 * - normal: only the cards DUE when the session began. A persisted review's
 *   due-only queue SHRINKS as graded cards schedule out (their due date is pushed
 *   past today), so the original due count is reconstructed as
 *   `already-graded + still-queued`. Anchoring on that also yields the correct
 *   starting total when RESUMING mid-session (restored tally + remaining queue).
 *
 * The previous code computed `graded + queueLen` LIVE on every render for ALL
 * modes. In cram (and any non-persisted review) the queue length is constant while
 * `graded` climbs, so the displayed total grew by one per grade; in persisted
 * normal mode it flickered up by one during each post-grade refetch. Freezing the
 * anchored value removes both the growth and the flicker while keeping the intended
 * cram-vs-normal difference (all cards vs due cards).
 */
export function progressTotal(
    queueLen: number,
    graded: number,
    cram: boolean,
): number {
    return cram ? queueLen : graded + queueLen
}

/**
 * Decide the next queue position after grading the card at `pos`, for NON-cram
 * (normal / persisted) reviews. Cram now traverses via `nextCramPos` instead
 * (cards loop until mastered), so the `cram: true` branch here is only exercised
 * by the standalone unit tests and the no-persistence fallback path.
 *
 * In a persisted non-cram review, scheduling pushes the graded card's due date
 * forward so it drops out of the due-only queue on the next refetch; the shorter
 * queue then shifts the *next* card into the current position, so we stay put
 * (mirrors deleteCurrent). With no persistence the card stays due, so we advance
 * by position to avoid re-showing it forever. Cram (no refetch) steps strictly
 * front-to-back (pos + 1).
 */
export function nextPosAfterGrade(
    pos: number,
    opts: { cram: boolean; persisted: boolean },
): number {
    if (opts.cram) return pos + 1
    return opts.persisted ? pos : pos + 1
}

/**
 * Cards graded in a persisted review whose new due date has not reached `rows` yet: itemKey →
 * the due value the card carried WHEN it was graded.
 *
 * Staying put (`nextPosAfterGrade`) leans on the host's refetch to drop the graded card, and that
 * refetch cannot be trusted to see the write: BaseView serves it from a cache that stays "fresh"
 * until the server's version bump arrives over SSE, which lands after the write's own response. So
 * the refetch came back with the pre-write rows, the same card was still `current()`, and it
 * turned back to its front — the reported "flips back, grade it again to move on" (and that second
 * grade wrote a second review). Hiding the graded card locally advances on the grade itself.
 *
 * An entry hides its card only while the row still carries the due value it was graded at; once
 * the refetch brings the new due the entry is inert, and `livePending` prunes it.
 */
export type PendingGrades = ReadonlyMap<string, unknown>

/** The due value a pending entry records for `it` — `null` for a never-scheduled card, so an
 *  absent and an empty-null column compare equal. */
export function pendingDue(it: QueueItem): unknown {
    return it.r.note[it.dueField] ?? null
}

/** The queue minus every card still pending (see `PendingGrades`). */
export function withoutPending(
    queue: QueueItem[],
    pending: PendingGrades,
): QueueItem[] {
    if (pending.size === 0) return queue
    return queue.filter(it => !isPending(it, pending))
}

/** The entries of `pending` that still hide a card in `queue` — the rest have landed (the row's
 *  due moved, or it left the due queue) and are dropped, so a later row shifting into a landed
 *  entry's index is never hidden by it. Returns `pending` itself when nothing changed. */
export function livePending(
    queue: QueueItem[],
    pending: PendingGrades,
): PendingGrades {
    if (pending.size === 0) return pending
    const live = new Map<string, unknown>()
    for (const it of queue)
        if (isPending(it, pending))
            live.set(itemKey(it), pending.get(itemKey(it)))
    return live.size === pending.size ? pending : live
}

function isPending(it: QueueItem, pending: PendingGrades): boolean {
    const k = itemKey(it)
    return pending.has(k) && pending.get(k) === pendingDue(it)
}

/**
 * Cram traversal: after grading the card at `pos`, find the next card still in the
 * cram pool — i.e. NOT yet rated "easy" — scanning forward from `pos` and WRAPPING
 * around to the front. Returns the queue position to show next, or `-1` when every
 * card has been mastered (all retired), which the view treats as "Cram complete".
 *
 * This is the cram-until-easy loop: grading a card "good" or "hard" leaves it in
 * the pool, so it resurfaces on a later wrap; only "easy" retires it. The user
 * therefore keeps re-reviewing the good/hard cards, round after round, until each
 * one is easy. Because the scan starts at `pos + 1` and wraps, the current round
 * finishes (every remaining pool card is shown once) before a still-unmastered
 * card comes back around — rather than immediately re-showing the card just graded.
 *
 * With a single card left in the pool, a good/hard grade returns that same `pos`
 * (it is the only non-retired item), so it is shown again until finally rated easy.
 * `retired` holds `itemKey()`s of cards already rated easy this session.
 */
export function nextCramPos(
    queue: QueueItem[],
    pos: number,
    retired: Set<string>,
): number {
    const n = queue.length
    for (let step = 1; step <= n; step++) {
        const i = (pos + step) % n
        if (!retired.has(itemKey(queue[i]))) return i
    }
    return -1 // every card mastered → session complete
}

/**
 * Reindex the cram `retired` pool after the row at `deletedIndex` is removed from
 * the deck. `retired` keys are `"<rowIndex>:<dir>"`, but `rowDelete` shifts every
 * higher row index DOWN by one on the refetch, so any key above the deleted row
 * must decrement to keep pointing at the same card; keys for the deleted row itself
 * are dropped. Without this, a stale key would either mask a survivor (skipping it
 * forever, so the session "completes" with cards unmastered) or match nothing (so
 * an already-easy card resurfaces). Returns a fresh array (stable signal identity).
 */
export function reindexRetiredAfterDelete(
    retired: Iterable<string>,
    deletedIndex: number,
): string[] {
    const out: string[] = []
    for (const key of retired) {
        const sep = key.lastIndexOf(':')
        const idx = Number(key.slice(0, sep))
        const dir = key.slice(sep + 1)
        if (idx === deletedIndex) continue // the row being deleted — drop its keys
        out.push(idx > deletedIndex ? `${idx - 1}:${dir}` : key)
    }
    return out
}

/**
 * The inverse of `reindexRetiredAfterDelete`, for undoing a delete: a row is put
 * back at `insertedIndex`, so every key at or above it shifts UP by one to keep
 * naming the same card. Keys keep their `:dir` suffix. Returns a fresh array.
 */
export function reindexRetiredAfterInsert(
    retired: Iterable<string>,
    insertedIndex: number,
): string[] {
    const out: string[] = []
    for (const key of retired) {
        const sep = key.lastIndexOf(':')
        const idx = Number(key.slice(0, sep))
        const dir = key.slice(sep + 1)
        out.push(idx >= insertedIndex ? `${idx + 1}:${dir}` : key)
    }
    return out
}

/**
 * `reindexRetiredAfterDelete` for the `PendingGrades` map: a delete that lands while a grade's
 * refetch is still in flight shifts every higher row down by one, and an entry left on its old
 * index would hide whichever row slid into it (an unscheduled row carries the same `null` due a
 * new card was graded at, so it matches and stays hidden for good). Returns `pending` itself when
 * nothing moved.
 */
export function reindexPendingAfterDelete(
    pending: PendingGrades,
    deletedIndex: number,
): PendingGrades {
    if (pending.size === 0) return pending
    const out = new Map<string, unknown>()
    for (const [key, due] of pending) {
        const [moved] = reindexRetiredAfterDelete([key], deletedIndex)
        if (moved) out.set(moved, due)
    }
    return out
}

/**
 * Whether a grade action may fire right now — the single-advance lock.
 *
 * A grade is valid only when the answer is REVEALED and no prior grade is still
 * settling (`grading` = its async row-write / refetch in flight). The view used
 * to guard on `revealed` alone, cleared synchronously at the start of grade();
 * but grade() then `await`s the row write, and during that gap the user could
 * re-reveal the SAME card and press again — grading it twice (the reported
 * "sometimes pressing a flashcard skips it twice"). Gating on the in-flight
 * `grading` flag as well guarantees exactly one advance per grade.
 */
export function canGrade(state: {
    revealed: boolean
    grading: boolean
}): boolean {
    return state.revealed && !state.grading
}

/**
 * Ephemeral per-deck review-session state, preserved across a tab
 * unmount→remount (switching AWAY from the flashcards tab and back) so returning
 * resumes where the user left off instead of resetting to card 1 with a zeroed
 * tally. `pos` is the cram-mode queue offset (a persisted review stays at 0 as
 * cards drop out); the three counts are the per-grade tally. Lives only for the
 * app session (module scope) — never written to disk.
 *
 * `retired` is the cram-until-easy pool bookkeeping: the `itemKey()`s of cards
 * already rated "easy" this cram session (empty in normal mode). Persisting it
 * lets a mid-cram tab switch resume with the mastered cards still retired.
 */
export interface SessionState {
    cram: boolean
    pos: number
    /** Forgotten cards (FSRS only). Absent in a session saved before `again` existed: loads as 0. */
    again?: number
    good: number
    hard: number
    easy: number
    retired: string[]
    /** The shuffle seed while shuffle is on (see `shuffleQueue`); null or absent = deck order. */
    shuffle?: number | null
}

/** A fresh, zeroed session (first open of a deck, or one with no saved state). */
export function emptySession(): SessionState {
    return {
        cram: false,
        pos: 0,
        again: 0,
        good: 0,
        hard: 0,
        easy: 0,
        retired: [],
        shuffle: null,
    }
}

// Session store, keyed by the deck's base path. Module scope so it survives a
// FlashcardsView unmount (tab switch) but not a full app reload — matching the
// noteCache / RowCache pattern of in-memory, SSE-lived caches.
const sessions = new Map<string, SessionState>()

/** Read the saved session for `key` (a deck's base path), or a fresh zeroed one.
 *  Returns a COPY — including a fresh `retired` array — so the caller's signal
 *  writes don't mutate the stored record. */
export function loadSession(key: string | undefined): SessionState {
    const saved = key ? sessions.get(key) : undefined
    return saved
        ? {
              ...saved,
              again: saved.again ?? 0,
              retired: [...(saved.retired ?? [])],
          }
        : emptySession()
}

/** Persist the session for `key`. A missing key is a no-op — an unsaved deck
 *  (e.g. an embedded query with no base path) has nothing to resume. Copies
 *  `retired` so later mutation of the caller's array can't reach the store. */
export function saveSession(
    key: string | undefined,
    state: SessionState,
): void {
    if (!key) return
    sessions.set(key, { ...state, retired: [...state.retired] })
}
