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
 * (normal / persisted) reviews. Cram keeps its own order (`cramRequeue`), so the
 * `cram: true` branch here is only exercised by the standalone unit tests.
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
 * Cram's learning order: the `itemKey()`s of the cards still to learn, the one on screen first.
 * Grading takes the head and puts it back by how it went, so a missed card comes back soon instead
 * of a whole deck later: `again` after `CRAM_GAPS.again` other cards, `hard` after
 * `CRAM_GAPS.hard`, `good` at the end of the round, and `easy` leaves the order (learned). With
 * fewer cards left than the gap, the card goes to the end, so with one card left it comes straight
 * back until it is easy.
 */
export const CRAM_GAPS = { again: 2, hard: 5 } as const

export function cramRequeue(
    order: readonly string[],
    response: 'again' | 'hard' | 'good' | 'easy',
): string[] {
    const [head, ...rest] = order
    if (head === undefined) return []
    if (response === 'easy') return rest
    if (response === 'good') return [...rest, head]
    const at = Math.min(CRAM_GAPS[response], rest.length)
    return [...rest.slice(0, at), head, ...rest.slice(at)]
}

/**
 * Bring a saved cram order in line with the deck as it is now: keys whose card is gone are
 * dropped, and a card added since (in neither the order nor `learned`) joins the end, unless the
 * cram covers only a chosen set (`only`, the missed cards of the last cram), which a new card is
 * not part of. Returns `order` itself when nothing changed, so a signal holding it does not fire.
 */
export function reconcileCramOrder(
    order: readonly string[],
    queueKeys: readonly string[],
    learned: ReadonlySet<string>,
    only: readonly string[] | null,
): readonly string[] {
    const present = new Set(queueKeys)
    const kept = order.filter(k => present.has(k))
    const inOrder = new Set(kept)
    const allowed = only ? new Set(only) : null
    const added = queueKeys.filter(
        k => !inOrder.has(k) && !learned.has(k) && (!allowed || allowed.has(k)),
    )
    if (added.length === 0 && kept.length === order.length) return order
    return [...kept, ...added]
}

/** `order` re-dealt in the queue's current order (shuffle turned on or off): the same cards, in
 *  the order the queue now lists them. */
export function sortByQueue(
    order: readonly string[],
    queueKeys: readonly string[],
): string[] {
    const rank = new Map(queueKeys.map((k, i) => [k, i]))
    return [...order].sort(
        (a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity),
    )
}

/** A short fingerprint of one card: its direction and both sides' text (FNV-1a). Cram keeps a
 *  card by `itemKey`, its position in the deck; the print is how a saved cram finds each card again
 *  once rows move (a delete or reorder in the cards list, an edit of the file while the app was
 *  closed). */
export function cardPrint(dir: CardDir, front: string, back: string): string {
    let h = 0x811c9dc5
    const text = `${dir}\u0000${front}\u0000${back}`
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0).toString(36)
}

const rowOf = (key: string) => Number(key.slice(0, key.lastIndexOf(':')))
const byRow = (a: string, b: string) => rowOf(a) - rowOf(b) || a.localeCompare(b)

/**
 * Where each card of the deck as it was (`before`: itemKey → print) sits in the deck as it is now
 * (`now`). Cards are matched by print, the k-th card with a print to the k-th card with it now, in
 * row order, so identical cards keep their order. A card whose print is gone keeps its key when
 * that key is still free in `now` (an edit of the card's text); otherwise it has no entry (deleted).
 */
export function remapByPrint(
    before: Readonly<Record<string, string>>,
    now: Readonly<Record<string, string>>,
): Map<string, string> {
    const group = (prints: Readonly<Record<string, string>>) => {
        const g = new Map<string, string[]>()
        for (const k of Object.keys(prints).sort(byRow)) {
            const list = g.get(prints[k])
            if (list) list.push(k)
            else g.set(prints[k], [k])
        }
        return g
    }
    const was = group(before)
    const is = group(now)
    const map = new Map<string, string>()
    const taken = new Set<string>()
    for (const [print, keys] of was) {
        const into = is.get(print) ?? []
        keys.forEach((k, i) => {
            if (i < into.length) {
                map.set(k, into[i])
                taken.add(into[i])
            }
        })
    }
    for (const k of Object.keys(before))
        if (!map.has(k) && k in now && !taken.has(k)) {
            map.set(k, k)
            taken.add(k)
        }
    return map
}

/** What a cram keeps per card, all by itemKey. */
export type CramKeys = {
    order: readonly string[] | null
    retired: readonly string[]
    misses: Readonly<Record<string, number>>
    only: readonly string[] | null
}

/** `keys` carried through `map` (from `remapByPrint`): every key moved to where its card is now,
 *  and a card that is gone dropped. Returns `keys` itself when no key moves. */
export function remapCram(keys: CramKeys, map: ReadonlyMap<string, string>): CramKeys {
    const all = [
        ...(keys.order ?? []),
        ...keys.retired,
        ...Object.keys(keys.misses),
        ...(keys.only ?? []),
    ]
    if (all.every(k => map.get(k) === k)) return keys
    const move = (list: readonly string[]) =>
        list.flatMap(k => (map.has(k) ? [map.get(k)!] : []))
    const misses: Record<string, number> = {}
    for (const [k, n] of Object.entries(keys.misses))
        if (map.has(k)) misses[map.get(k)!] = n
    return {
        order: keys.order ? move(keys.order) : null,
        retired: move(keys.retired),
        misses,
        only: keys.only ? move(keys.only) : null,
    }
}

/** One card of a deleted row, as the cram held it: put back by `placeRestored` once undo brings
 *  the row back. `pos` is its place in the order, null when it was learned or not in this cram. */
export type RestoredCard = {
    print: string
    pos: number | null
    learned: boolean
    misses: number
    inOnly: boolean
}

/**
 * Put the cards of an undone delete back where the cram had them, once the deck holds them again
 * (`now`). A card is found by print among the keys the cram does not hold yet, or holds only at the
 * end of the order where a refetch appended it. Returns null while any card is not in the deck yet.
 */
export function placeRestored(
    keys: CramKeys,
    cards: readonly RestoredCard[],
    now: Readonly<Record<string, string>>,
): CramKeys | null {
    const held = new Set([...keys.retired, ...(keys.order ?? [])])
    const found: { card: RestoredCard; key: string }[] = []
    const used = new Set<string>()
    for (const card of cards) {
        const free = Object.keys(now)
            .sort(byRow)
            .filter(k => now[k] === card.print && !used.has(k))
        const key = free.find(k => !held.has(k)) ?? free.at(-1)
        if (key === undefined) return null
        used.add(key)
        found.push({ card, key })
    }
    let order = (keys.order ?? []).filter(k => !used.has(k))
    const retired = keys.retired.filter(k => !used.has(k))
    const misses = { ...keys.misses }
    let only = keys.only ? keys.only.filter(k => !used.has(k)) : null
    const placed = [...found].sort((a, b) => (a.card.pos ?? 0) - (b.card.pos ?? 0))
    for (const { card, key } of placed) {
        if (card.learned) retired.push(key)
        else if (card.pos !== null) {
            const at = Math.min(card.pos, order.length)
            order = [...order.slice(0, at), key, ...order.slice(at)]
        }
        if (card.misses > 0) misses[key] = card.misses
        else delete misses[key]
        if (card.inOnly && only) only = [...only, key]
    }
    return { order: keys.order ? order : null, retired, misses, only }
}

/** A saved normal-mode review belongs to the day it was made: on a later day the tally and
 *  position start over (shuffle stays). A cram carries over, since it keeps no due dates. */
export function sessionForToday(s: SessionState, today: string): SessionState {
    if (s.cram || !s.day || s.day === today) return s
    return { ...emptySession(), shuffle: s.shuffle ?? null }
}

/** The cards that took the most tries in a cram: keys with at least one miss, most first, ties in
 *  the order given (the deck's), at most `limit`. */
export function hardestCards(
    misses: Readonly<Record<string, number>>,
    deckOrder: readonly string[],
    limit = 5,
): { key: string; misses: number }[] {
    return deckOrder
        .filter(k => (misses[k] ?? 0) > 0)
        .map(k => ({ key: k, misses: misses[k] }))
        .sort((a, b) => b.misses - a.misses)
        .slice(0, limit)
}

/**
 * Per-deck review-session state, kept across a tab switch (module scope) and across a reload of
 * the app (written through to localStorage), so returning to a deck resumes where the user left
 * off. `pos` is the normal-mode queue offset (a persisted review stays at 0 as cards drop out);
 * the counts are the per-grade tally.
 *
 * Cram keeps its own state: `retired` holds the `itemKey()`s of cards already learned (graded
 * easy), `order` the cards still to learn in the order they come up (see `cramRequeue`), `misses`
 * how many times each card was graded anything but easy, and `only` the set a "cram the missed
 * ones" session covers (null for the whole deck).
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
    /** Cram: the cards still to learn, head first. Absent = not started (every card, deck order). */
    order?: string[] | null
    /** Cram: itemKey → times graded again, hard or good. */
    misses?: Record<string, number>
    /** Cram: the only cards this cram covers, or null for every card. */
    only?: string[] | null
    /** Cram: itemKey → `cardPrint` of the deck the keys were saved against. */
    prints?: Record<string, string> | null
    /** The local date the session was saved on (`sessionForToday`). */
    day?: string | null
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
        order: null,
        misses: {},
        only: null,
        prints: null,
        day: null,
        shuffle: null,
    }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>

const STORE_PREFIX = 'bismuth.flashcards.session:'

const defaultStore = (): Store | undefined =>
    typeof localStorage === 'undefined' ? undefined : localStorage

// Session store, keyed by the deck's base path: module scope for a tab switch, and localStorage
// behind it so a reload of the app resumes too (as cardFold.ts keeps a kanban card's fold).
const sessions = new Map<string, SessionState>()

// Which vault the sessions belong to (the backend's address), so two vaults with a deck at the same
// path keep separate sessions. FlashcardsView sets it once at load; tests leave it empty.
let scopeOf: () => string = () => ''

/** Name the vault sessions are kept under: called once with the api's base address. */
export function setSessionScope(scope: () => string): void {
    scopeOf = scope
}

const memoryKey = (key: string) => `${scopeOf()}\u0000${key}`
const storeKey = (key: string) => {
    const scope = scopeOf()
    return STORE_PREFIX + key + (scope ? `::${scope}` : '')
}

function readStored(key: string, store: Store | undefined): SessionState | undefined {
    try {
        const raw = store?.getItem(storeKey(key))
        if (!raw) return undefined
        const parsed = JSON.parse(raw) as Partial<SessionState>
        if (!parsed || typeof parsed !== 'object') return undefined
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
        const keys = (v: unknown) =>
            Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : null
        const stringMap = (v: unknown) => {
            if (!v || typeof v !== 'object') return null
            const out: Record<string, string> = {}
            for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x
            return out
        }
        const misses: Record<string, number> = {}
        if (parsed.misses && typeof parsed.misses === 'object')
            for (const [k, n] of Object.entries(parsed.misses))
                if (typeof n === 'number' && n > 0) misses[k] = n
        return {
            cram: parsed.cram === true,
            pos: num(parsed.pos),
            again: num(parsed.again),
            good: num(parsed.good),
            hard: num(parsed.hard),
            easy: num(parsed.easy),
            retired: keys(parsed.retired) ?? [],
            order: keys(parsed.order),
            misses,
            only: keys(parsed.only),
            prints: stringMap(parsed.prints),
            day: typeof parsed.day === 'string' ? parsed.day : null,
            shuffle: typeof parsed.shuffle === 'number' ? parsed.shuffle : null,
        }
    } catch {
        return undefined
    }
}

function copySession(s: SessionState): SessionState {
    return {
        ...s,
        again: s.again ?? 0,
        retired: [...(s.retired ?? [])],
        order: s.order ? [...s.order] : null,
        misses: { ...(s.misses ?? {}) },
        only: s.only ? [...s.only] : null,
        prints: s.prints ? { ...s.prints } : null,
    }
}

/** Read the saved session for `key` (a deck's base path), or a fresh zeroed one: from this app
 *  session first, then from the last one. Returns a COPY, so the caller's signal writes don't
 *  mutate the stored record. */
export function loadSession(
    key: string | undefined,
    store: Store | undefined = defaultStore(),
): SessionState {
    if (!key) return emptySession()
    const saved = sessions.get(memoryKey(key)) ?? readStored(key, store)
    return saved ? copySession(saved) : emptySession()
}

/** Persist the session for `key`. A missing key is a no-op — an unsaved deck (e.g. an embedded
 *  query with no base path) has nothing to resume. A full or blocked store only loses the resume
 *  after a reload. */
export function saveSession(
    key: string | undefined,
    state: SessionState,
    store: Store | undefined = defaultStore(),
): void {
    if (!key) return
    const copy = copySession(state)
    sessions.set(memoryKey(key), copy)
    try {
        store?.setItem(storeKey(key), JSON.stringify(copy))
    } catch {
        // Kept for this app session only.
    }
}

/** Forget every in-memory session (tests, which share the module). */
export function clearSessionsForTest(): void {
    sessions.clear()
}
