import { test, expect } from 'bun:test'
import {
    buildQueue,
    shuffleQueue,
    backField,
    itemKey,
    reindexRetiredAfterDelete,
    reindexPendingAfterDelete,
    reindexRetiredAfterInsert,
    canGrade,
    progressTotal,
    nextPosAfterGrade,
    withoutPending,
    livePending,
    pendingDue,
    emptySession,
    loadSession,
    saveSession,
    clearSessionsForTest,
    cramRequeue,
    reconcileCramOrder,
    sortByQueue,
    hardestCards,
    cardPrint,
    remapByPrint,
    remapCram,
    placeRestored,
    sessionForToday,
    setSessionScope,
    type QueueItem,
    type SessionState,
} from './flashcardsQueue'
import type { Row } from '../../../core/src/bases/types'

// buildQueue only reads r.note, so a minimal stub suffices.
const row = (note: Record<string, unknown>): Row => ({ note }) as Row

test("backField appends 'Back' to a forward field name", () => {
    expect(backField('due')).toBe('dueBack')
    expect(backField('nextReview')).toBe('nextReviewBack')
})

test('non-bidirectional: one forward entry per row', () => {
    const rows = [
        row({ front: 'a', back: 'b' }),
        row({ front: 'c', back: 'd' }),
    ]
    const q = buildQueue(rows, 'due', '2026-05-30', false, false)
    expect(q.length).toBe(2)
    expect(q.every(it => it.dir === 'fwd' && it.dueField === 'due')).toBe(true)
    expect(q.map(it => it.index)).toEqual([0, 1])
})

test('bidirectional cram: fwd then rev per row, with distinct due columns', () => {
    const rows = [row({ front: 'a', back: 'b' })]
    const q = buildQueue(rows, 'due', '2026-05-30', true, true)
    expect(q.map(it => it.dir)).toEqual(['fwd', 'rev'])
    expect(q[0].dueField).toBe('due')
    expect(q[1].dueField).toBe('dueBack')
    expect(q.every(it => it.index === 0)).toBe(true)
})

test('bidirectional due filter is per-direction (forward future, reverse past)', () => {
    const rows = [
        row({
            front: 'a',
            back: 'b',
            due: '2026-12-01',
            dueBack: '2026-01-01',
        }),
    ]
    const q = buildQueue(rows, 'due', '2026-05-30', false, true)
    expect(q.length).toBe(1)
    expect(q[0].dir).toBe('rev') // only the reverse direction is due
})

test('bidirectional new card (empty schedules) is due in both directions', () => {
    const rows = [row({ front: 'a', back: 'b' })] // no due / dueBack
    const q = buildQueue(rows, 'due', '2026-05-30', false, true)
    expect(q.map(it => it.dir)).toEqual(['fwd', 'rev'])
})

test('non-bidirectional ignores reverse schedule columns', () => {
    const rows = [
        row({
            front: 'a',
            back: 'b',
            due: '2026-12-01',
            dueBack: '2026-01-01',
        }),
    ]
    const q = buildQueue(rows, 'due', '2026-05-30', false, false)
    expect(q.length).toBe(0) // forward not due, reverse never considered
})

// ── canGrade: the single-advance lock (double-skip guard) ──────────────────
test('canGrade requires a revealed answer and no grade already in flight', () => {
    expect(canGrade({ revealed: true, grading: false })).toBe(true)
    // Not revealed yet: a number key must not grade a hidden card.
    expect(canGrade({ revealed: false, grading: false })).toBe(false)
    // A prior grade is still settling (its async row-write / refetch): a second
    // press is blocked so it can't advance a second card. This is the fix for
    // "sometimes pressing a flashcard skips it twice".
    expect(canGrade({ revealed: true, grading: true })).toBe(false)
    expect(canGrade({ revealed: false, grading: true })).toBe(false)
})

test('single-advance-per-grade: a re-press during an in-flight grade is a no-op', () => {
    // Simulate the view's guard sequence. First press passes, flips `grading` on,
    // and clears `revealed`; a rapid second press (even after a re-reveal) is
    // rejected until the first grade settles, so exactly one advance happens.
    let advances = 0
    const state = { revealed: true, grading: false }
    const press = () => {
        if (!canGrade(state)) return
        state.grading = true // lock (set synchronously, before the async write)
        state.revealed = false
        advances++
    }
    press() // first grade — advances
    press() // immediate re-press while grading — rejected
    state.revealed = true // user re-reveals the same (still-current) card
    press() // still grading — rejected
    expect(advances).toBe(1)
    state.grading = false // first grade settled
    state.revealed = true
    press() // now a fresh grade is allowed
    expect(advances).toBe(2)
})

// ── Session persistence: resume position + tally across unmount→remount ────
test('emptySession is a fresh zeroed session', () => {
    expect(emptySession()).toEqual({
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
    })
})

test('a session saved without an again count loads as 0, and one with it keeps it', () => {
    saveSession('deck-legacy.md', {
        cram: false,
        pos: 1,
        good: 2,
        hard: 1,
        easy: 0,
        retired: [],
    })
    expect(loadSession('deck-legacy.md').again).toBe(0)
    saveSession('deck-again.md', {
        cram: false,
        pos: 1,
        again: 3,
        good: 2,
        hard: 1,
        easy: 0,
        retired: [],
    })
    expect(loadSession('deck-again.md').again).toBe(3)
})

test('loadSession returns a fresh session for an unseen or undefined key', () => {
    expect(loadSession('deck-never-seen.md')).toEqual(emptySession())
    expect(loadSession(undefined)).toEqual(emptySession()) // embedded query, no base path
})

test('saveSession then loadSession resumes the exact position and tally', () => {
    const key = 'reading/Spanish.md'
    const mid: SessionState = {
        cram: true,
        pos: 3,
        good: 5,
        hard: 2,
        easy: 4,
        retired: ['1:fwd', '2:fwd'],
    }
    saveSession(key, mid)
    // A remount reads it back — the user returns to card 4 (pos 3) with their tally
    // and cram-mastered pool intact.
    expect(loadSession(key)).toEqual({ ...emptySession(), ...mid, shuffle: undefined, day: undefined })
})

test("loadSession returns a COPY so signal writes don't mutate the stored record", () => {
    const key = 'deck-copy.md'
    saveSession(key, {
        cram: false,
        pos: 2,
        good: 1,
        hard: 0,
        easy: 0,
        retired: ['0:fwd'],
    })
    const a = loadSession(key)
    a.pos = 99 // mutate the caller's copy (as a signal write would)
    a.retired.push('9:fwd') // mutate the copied array too
    expect(loadSession(key).pos).toBe(2) // store is unchanged
    expect(loadSession(key).retired).toEqual(['0:fwd']) // array not aliased into the store
})

test('saveSession(undefined) is a no-op (nothing to resume for an unsaved deck)', () => {
    expect(() => saveSession(undefined, emptySession())).not.toThrow()
    expect(loadSession(undefined)).toEqual(emptySession())
})

// ── progressTotal: the frozen progress denominator (the count-drift fix) ────
//
// These prove the semantics that make the header total well-defined per mode and
// prevent it from climbing during review — the reported "total card count changes
// between cram mode and normal studying, and sometimes the card count goes up".

test('progressTotal cram = deck size and is independent of how many are graded', () => {
    // Cram counts EVERY card; the same deck yields the same total no matter the tally.
    expect(progressTotal(5, 0, true)).toBe(5)
    expect(progressTotal(5, 3, true)).toBe(5)
    expect(progressTotal(5, 5, true)).toBe(5)
})

test('progressTotal normal = due count, reconstructed as graded + still-queued', () => {
    // Fresh normal session (nothing graded yet): total is just the due-queue length.
    expect(progressTotal(4, 0, false)).toBe(4)
    // Resuming mid-session: 3 already graded + 1 still queued rebuilds the original 4.
    expect(progressTotal(1, 3, false)).toBe(4)
    // Same original total regardless of how far along the resume is.
    expect(progressTotal(2, 2, false)).toBe(4)
})

test('cram vs normal totals are each deterministic for a fixed deck', () => {
    // A deck of 3 cards; two are due, one is scheduled into the future.
    const rows = [
        row({ front: 'a', back: 'b' }), // new -> due
        row({ front: 'c', back: 'd', due: '2026-01-01' }), // past -> due
        row({ front: 'e', back: 'f', due: '2026-12-01' }), // future -> not due
    ]
    const today = '2026-05-30'
    const cramLen = buildQueue(rows, 'due', today, true, false).length // all 3
    const normalLen = buildQueue(rows, 'due', today, false, false).length // 2 due

    // Each mode's total is fixed and reproducible for the fixed deck...
    expect(progressTotal(cramLen, 0, true)).toBe(3)
    expect(progressTotal(cramLen, 0, true)).toBe(3) // recompute -> same
    expect(progressTotal(normalLen, 0, false)).toBe(2)
    expect(progressTotal(normalLen, 0, false)).toBe(2)
    // ...and cram (all cards) covers at least as many as normal (due only).
    expect(cramLen).toBeGreaterThanOrEqual(normalLen)
})

// Mirror the view's frozen-total anchoring: capture progressTotal ONCE when the
// queue first has cards, then keep it fixed while grading mutates the live queue /
// tally. `anchor(len)` is a no-op after the first non-empty queue (matches the
// `sessionTotal() === null && len > 0` guard in FlashcardsView).
function makeSession(cram: boolean) {
    let total: number | null = null
    let graded = 0
    return {
        anchor(queueLen: number) {
            if (total === null && queueLen > 0)
                total = progressTotal(queueLen, graded, cram)
        },
        grade() {
            graded += 1
        },
        get total() {
            return total ?? 0
        },
        get graded() {
            return graded
        },
    }
}

test('cram: total is anchored at deck size and never grows across a full pass', () => {
    const N = 5
    const s = makeSession(true)
    const totals: number[] = []
    // The cram queue length is CONSTANT (cram writes no scheduling, no refetch).
    for (let pos = 0; pos < N; pos++) {
        s.anchor(N) // re-check the anchor each render (only the first sticks)
        totals.push(s.total)
        s.grade() // grade this card, advance
    }
    s.anchor(N)
    totals.push(s.total)
    // Frozen at 5 the whole way — the old `graded + queueLen` would have gone 5,6,7,8,9,10.
    expect(totals).toEqual([5, 5, 5, 5, 5, 5])
    expect(Math.max(...totals)).toBe(Math.min(...totals))
})

test('normal persisted: total holds as the due queue shrinks and graded grows', () => {
    const D = 4 // four due cards at session start
    const s = makeSession(false)
    let remaining = D
    const totals: number[] = []
    for (let i = 0; i < D; i++) {
        s.anchor(remaining) // first anchor -> 4; later calls are no-ops
        totals.push(s.total)
        // grade() then the post-grade refetch drops the graded card out of the due queue
        s.grade()
        remaining -= 1
        // Invariant the view relies on: graded + still-queued == frozen total, always.
        expect(s.graded + remaining).toBe(4)
    }
    expect(totals).toEqual([4, 4, 4, 4])
    expect(s.total).toBe(4) // still 4 at completion (graded === total)
})

test("total does not grow even if a graded card is requeued ('Again')", () => {
    // Model an "Again"-style requeue: the graded card is put BACK, so the live queue
    // length does NOT shrink (and could even grow). The frozen session total must not
    // move regardless — requeuing re-reviews a card, it does not add to the deck.
    const s = makeSession(false)
    s.anchor(3) // 3 cards due at start -> total 3
    const totals: number[] = []
    // Live queue length fluctuates up and down as cards are requeued; total is frozen.
    for (const liveLen of [3, 4, 3, 2, 3, 1, 0]) {
        s.grade()
        s.anchor(liveLen) // no-op: already anchored
        totals.push(s.total)
    }
    expect(totals.every(t => t === 3)).toBe(true)
})

// ── No regression to the just-landed single-advance + persistence behavior ──
test('progressTotal fix does not disturb canGrade / nextPosAfterGrade semantics', () => {
    // canGrade unchanged: reveal + not in-flight.
    expect(canGrade({ revealed: true, grading: false })).toBe(true)
    expect(canGrade({ revealed: true, grading: true })).toBe(false)
    // nextPosAfterGrade unchanged: cram steps forward; persisted normal stays put.
    expect(nextPosAfterGrade(2, { cram: true, persisted: false })).toBe(3)
    expect(nextPosAfterGrade(2, { cram: false, persisted: true })).toBe(2)
    expect(nextPosAfterGrade(2, { cram: false, persisted: false })).toBe(3)
})

test('session persistence is unchanged (SessionState carries no frozen total)', () => {
    // The frozen denominator lives only in a view signal and is re-anchored on
    // remount from the restored tally + remaining queue, so SessionState is untouched.
    const key = 'deck-total-freeze.md'
    const mid: SessionState = {
        cram: false,
        pos: 2,
        good: 1,
        hard: 1,
        easy: 0,
        retired: [],
    }
    saveSession(key, mid)
    const restored = loadSession(key)
    expect(restored).toEqual({ ...emptySession(), ...mid, shuffle: undefined, day: undefined })
    // Re-anchoring on remount reconstructs the original due total from restored state:
    // 2 graded + (say) 2 still queued == 4 due at session start.
    expect(
        progressTotal(
            2,
            restored.good + restored.hard + restored.easy,
            restored.cram,
        ),
    ).toBe(4)
})

// ── Cram: learning order, misses and the cards that took the most tries ─────────

test("itemKey encodes row index + direction so a bidirectional row's two sides differ", () => {
    const it = (index: number, dir: 'fwd' | 'rev'): QueueItem => ({
        r: row({}),
        index,
        dir,
        dueField: 'due',
    })
    expect(itemKey(it(0, 'fwd'))).toBe('0:fwd')
    expect(itemKey(it(0, 'rev'))).toBe('0:rev') // same row, other direction — distinct key
    expect(itemKey(it(3, 'fwd'))).toBe('3:fwd')
})

test('cramRequeue: again comes back after 2 cards, hard after 5, good at the end, easy leaves', () => {
    const order = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    expect(cramRequeue(order, 'again')).toEqual(['b', 'c', 'a', 'd', 'e', 'f', 'g', 'h'])
    expect(cramRequeue(order, 'hard')).toEqual(['b', 'c', 'd', 'e', 'f', 'a', 'g', 'h'])
    expect(cramRequeue(order, 'good')).toEqual(['b', 'c', 'd', 'e', 'f', 'g', 'h', 'a'])
    expect(cramRequeue(order, 'easy')).toEqual(['b', 'c', 'd', 'e', 'f', 'g', 'h'])
})

test('cramRequeue: a gap longer than the rest puts the card last; one card stays until easy', () => {
    expect(cramRequeue(['a', 'b'], 'hard')).toEqual(['b', 'a'])
    expect(cramRequeue(['a'], 'again')).toEqual(['a'])
    expect(cramRequeue(['a'], 'easy')).toEqual([])
    expect(cramRequeue([], 'good')).toEqual([])
})

test('full cram: every card is learned, and a missed card comes back sooner than a good one', () => {
    const plan: Record<string, ('again' | 'hard' | 'good' | 'easy')[]> = {
        a: ['again', 'easy'],
        b: ['good', 'easy'],
        c: ['easy'],
        d: ['hard', 'good', 'easy'],
    }
    let order: string[] = ['a', 'b', 'c', 'd']
    const seen: string[] = []
    const misses: Record<string, number> = {}
    let guard = 0
    while (order.length && guard++ < 50) {
        const k = order[0]
        seen.push(k)
        const g = plan[k].shift()!
        if (g !== 'easy') misses[k] = (misses[k] ?? 0) + 1
        order = cramRequeue(order, g)
    }
    expect(order).toEqual([])
    expect(seen.slice(0, 4)).toEqual(['a', 'b', 'c', 'a']) // again: back after 2 cards
    expect(seen.filter(k => k === 'd').length).toBe(3)
    expect(hardestCards(misses, ['a', 'b', 'c', 'd'])).toEqual([
        { key: 'd', misses: 2 },
        { key: 'a', misses: 1 },
        { key: 'b', misses: 1 },
    ])
})

test('reconcileCramOrder drops removed cards and appends new ones, never learned ones', () => {
    const order = ['2:fwd', '0:fwd']
    expect(reconcileCramOrder(order, ['0:fwd', '1:fwd', '2:fwd'], new Set(['1:fwd']), null)).toBe(order)
    expect(
        reconcileCramOrder(order, ['0:fwd', '1:fwd', '2:fwd', '3:fwd'], new Set(['1:fwd']), null),
    ).toEqual(['2:fwd', '0:fwd', '3:fwd'])
    expect(reconcileCramOrder(order, ['0:fwd'], new Set(), null)).toEqual(['0:fwd'])
})

test('reconcileCramOrder: a cram of the missed ones takes in no new card', () => {
    const order = ['1:fwd']
    expect(reconcileCramOrder(order, ['0:fwd', '1:fwd', '2:fwd'], new Set(), ['1:fwd'])).toBe(order)
})

test('sortByQueue re-deals the remaining cards in the queue order', () => {
    expect(sortByQueue(['0:fwd', '2:fwd', '1:fwd'], ['2:fwd', '1:fwd', '0:fwd'])).toEqual([
        '2:fwd',
        '1:fwd',
        '0:fwd',
    ])
})

test('cardPrint tells cards apart by direction and text, and is stable', () => {
    expect(cardPrint('fwd', 'a', 'b')).toBe(cardPrint('fwd', 'a', 'b'))
    expect(cardPrint('fwd', 'a', 'b')).not.toBe(cardPrint('rev', 'a', 'b'))
    expect(cardPrint('fwd', 'ab', '')).not.toBe(cardPrint('fwd', 'a', 'b'))
})

// A deck as itemKey → print, one forward card per row, from each row's text.
const deckPrints = (rows: string[]) =>
    Object.fromEntries(rows.map((t, i) => [`${i}:fwd`, cardPrint('fwd', t, '')]))

test('remapByPrint follows cards through a delete in the cards list', () => {
    const before = deckPrints(['a', 'b', 'c', 'd', 'e'])
    const now = deckPrints(['a', 'b', 'd', 'e'])
    const map = remapByPrint(before, now)
    expect(map.get('0:fwd')).toBe('0:fwd')
    expect(map.get('2:fwd')).toBeUndefined()
    expect(map.get('3:fwd')).toBe('2:fwd')
    expect(map.get('4:fwd')).toBe('3:fwd')
})

test('remapByPrint follows a reorder, keeps identical cards in order, and keeps an edited card', () => {
    const map = remapByPrint(deckPrints(['a', 'x', 'b', 'x']), deckPrints(['b', 'x', 'a', 'x']))
    expect(map.get('0:fwd')).toBe('2:fwd')
    expect(map.get('2:fwd')).toBe('0:fwd')
    expect(map.get('1:fwd')).toBe('1:fwd')
    expect(map.get('3:fwd')).toBe('3:fwd')
    const edited = remapByPrint(deckPrints(['a', 'b']), deckPrints(['a', 'B']))
    expect(edited.get('1:fwd')).toBe('1:fwd')
})

test('remapCram carries order, learned, misses and only to the cards new rows, and drops a deleted card', () => {
    const map = remapByPrint(deckPrints(['a', 'b', 'c', 'd', 'e']), deckPrints(['a', 'b', 'd', 'e']))
    const keys = {
        order: ['3:fwd', '2:fwd', '0:fwd'],
        retired: ['4:fwd'],
        misses: { '3:fwd': 2, '2:fwd': 1 },
        only: ['3:fwd', '2:fwd'],
    }
    expect(remapCram(keys, map)).toEqual({
        order: ['2:fwd', '0:fwd'],
        retired: ['3:fwd'],
        misses: { '2:fwd': 2 },
        only: ['2:fwd'],
    })
    const same = remapByPrint(deckPrints(['a', 'b']), deckPrints(['a', 'b']))
    const unchanged = { order: ['1:fwd'], retired: [], misses: {}, only: null }
    expect(remapCram(unchanged, same)).toBe(unchanged)
})

test('placeRestored puts an undone card back at its place, learned or missed as before', () => {
    const now = deckPrints(['a', 'b', 'c'])
    const keys = { order: ['0:fwd', '2:fwd'], retired: [], misses: {}, only: null }
    const back = placeRestored(
        keys,
        [{ print: now['1:fwd'], pos: 0, learned: false, misses: 2, inOnly: false }],
        now,
    )
    expect(back).toEqual({ order: ['1:fwd', '0:fwd', '2:fwd'], retired: [], misses: { '1:fwd': 2 }, only: null })
    const learned = placeRestored(
        keys,
        [{ print: now['1:fwd'], pos: null, learned: true, misses: 0, inOnly: false }],
        now,
    )
    expect(learned?.retired).toEqual(['1:fwd'])
    expect(learned?.order).toEqual(['0:fwd', '2:fwd'])
})

test('placeRestored waits while the row is not back yet', () => {
    const keys = { order: ['0:fwd'], retired: [], misses: {}, only: null }
    const card = { print: cardPrint('fwd', 'z', ''), pos: 0, learned: false, misses: 0, inOnly: false }
    expect(placeRestored(keys, [card], deckPrints(['a']))).toBeNull()
})

test('sessionForToday starts a review over on a later day, keeps a cram and the same day', () => {
    const s: SessionState = { ...emptySession(), pos: 4, good: 30, shuffle: 7, day: '2026-12-14' }
    expect(sessionForToday(s, '2026-12-14')).toBe(s)
    expect(sessionForToday(s, '2026-12-15')).toEqual({ ...emptySession(), shuffle: 7 })
    const c: SessionState = { ...s, cram: true }
    expect(sessionForToday(c, '2026-12-15')).toBe(c)
})

test('two vaults with a deck at the same path keep separate sessions', () => {
    clearSessionsForTest()
    const data = new Map<string, string>()
    const store = {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
    }
    let vault = 'http://a'
    setSessionScope(() => vault)
    try {
        saveSession('decks/f.md', { ...emptySession(), good: 3 }, store)
        vault = 'http://b'
        expect(loadSession('decks/f.md', store).good).toBe(0)
        clearSessionsForTest()
        vault = 'http://a'
        expect(loadSession('decks/f.md', store).good).toBe(3)
    } finally {
        setSessionScope(() => '')
        clearSessionsForTest()
    }
})

test('hardestCards keeps only missed cards, most first, ties in deck order, capped', () => {
    const misses = { a: 1, b: 4, c: 0, d: 1, e: 2, f: 1, g: 1 }
    expect(hardestCards(misses, ['a', 'b', 'c', 'd', 'e', 'f', 'g']).map(h => h.key)).toEqual([
        'b',
        'e',
        'a',
        'd',
        'f',
    ])
    expect(hardestCards({}, ['a'])).toEqual([])
})

// ── The session survives a reload: written through to storage ───────────────
function fakeStore(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
    const data = new Map<string, string>()
    return {
        data,
        getItem: k => data.get(k) ?? null,
        setItem: (k, v) => void data.set(k, v),
    }
}

test('a cram in progress comes back after a reload of the app', () => {
    const store = fakeStore()
    const mid: SessionState = {
        ...emptySession(),
        cram: true,
        good: 2,
        retired: ['0:fwd'],
        order: ['2:fwd', '1:fwd'],
        misses: { '1:fwd': 2 },
    }
    saveSession('reload/deck.base.jsonl', mid, store)
    clearSessionsForTest() // the app restarts: only storage is left
    expect(loadSession('reload/deck.base.jsonl', store)).toEqual(mid)
})

test('a broken or foreign stored session loads as a fresh one', () => {
    const store = fakeStore()
    store.data.set('bismuth.flashcards.session:bad.md', '{not json')
    expect(loadSession('bad.md', store)).toEqual(emptySession())
    store.data.set(
        'bismuth.flashcards.session:odd.md',
        JSON.stringify({ cram: 'yes', pos: 'x', order: [1, 'a'], misses: { a: -1, b: 2 } }),
    )
    const s = loadSession('odd.md', store)
    expect(s.cram).toBe(false)
    expect(s.pos).toBe(0)
    expect(s.order).toEqual(['a'])
    expect(s.misses).toEqual({ b: 2 })
})

test('a store that refuses writes still keeps the session for this app session', () => {
    const store = {
        getItem: () => null,
        setItem: () => {
            throw new Error('full')
        },
    }
    const s = { ...emptySession(), pos: 4 }
    expect(() => saveSession('full.md', s, store)).not.toThrow()
    expect(loadSession('full.md', store).pos).toBe(4)
})

// ── reindexRetiredAfterDelete: keep the cram pool valid when a row is deleted ───
//
// rowDelete shifts higher row indices down by one on the refetch. The index-keyed
// retired pool must follow, or a stale key masks a survivor (premature "complete")
// or matches nothing (an already-easy card resurfaces). See deleteCurrent (cram).

test("reindexRetiredAfterDelete drops the deleted row's keys and shifts higher ones down", () => {
    // Deck indices 0..3 with several mastered; delete row 1.
    const retired = ['0:fwd', '1:fwd', '2:fwd', '3:rev']
    expect(reindexRetiredAfterDelete(retired, 1).sort()).toEqual(
        ['0:fwd', '1:fwd', '2:rev'].sort(),
    )
    // 0 stays 0; 1 (deleted) dropped; 2 -> 1; 3 -> 2 (dir preserved).
})

test('reindexRetiredAfterDelete leaves lower indices untouched when a high row goes', () => {
    expect(reindexRetiredAfterDelete(['0:fwd', '1:fwd'], 2)).toEqual([
        '0:fwd',
        '1:fwd',
    ])
})

test('reindexRetiredAfterDelete preserves both directions of a bidirectional row', () => {
    // Delete row 0; row 2's fwd+rev keys both shift to index 1.
    expect(reindexRetiredAfterDelete(['2:fwd', '2:rev'], 0).sort()).toEqual(
        ['1:fwd', '1:rev'].sort(),
    )
})

test('reindexRetiredAfterDelete on an empty pool returns empty', () => {
    expect(reindexRetiredAfterDelete([], 3)).toEqual([])
})

test('reindexRetiredAfterInsert shifts keys at or above the inserted index up, keeps dir', () => {
    expect(
        reindexRetiredAfterInsert(['0:fwd', '1:fwd', '2:rev'], 1).sort(),
    ).toEqual(['0:fwd', '2:fwd', '3:rev'].sort())
})

test('reindexRetiredAfterInsert undoes reindexRetiredAfterDelete for surviving rows', () => {
    const before = ['0:fwd', '3:fwd', '4:rev']
    const afterDelete = reindexRetiredAfterDelete(before, 2)
    expect(reindexRetiredAfterInsert(afterDelete, 2).sort()).toEqual(
        before.sort(),
    )
})

test('reindexRetiredAfterInsert on an empty pool returns empty', () => {
    expect(reindexRetiredAfterInsert([], 0)).toEqual([])
})

// Regression: a persisted grade used to leave the graded card as `current()` until the host's
// refetch saw the write — which it did not (a cache still "fresh" until the SSE bump), so the card
// turned back to its front and had to be graded a second time.
test('a pending grade hides its card at once, while the rows still hold the pre-write due', () => {
    const rows = [
        row({ front: 'a', due: '2026-01-01' }),
        row({ front: 'b', due: null }),
        row({ front: 'c', due: '2026-01-02' }),
    ]
    const q = buildQueue(rows, 'due', '2026-01-05', false)
    const pending = new Map([[itemKey(q[0]), pendingDue(q[0])]])
    const shown = withoutPending(q, pending)
    // stay-put pos 0 now lands on the NEXT card, not the one just graded
    expect(shown.map(it => it.r.note.front)).toEqual(['b', 'c'])
    expect(
        shown[nextPosAfterGrade(0, { cram: false, persisted: true })].r.note
            .front,
    ).toBe('b')
})

test('a never-scheduled card is hidden by its pending grade too', () => {
    const q = buildQueue(
        [row({ front: 'a' }), row({ front: 'b', due: null })],
        'due',
        '2026-01-05',
        false,
    )
    const pending = new Map([[itemKey(q[0]), pendingDue(q[0])]])
    expect(withoutPending(q, pending).map(it => it.r.note.front)).toEqual(['b'])
})

test('once the refetch brings the new due, the entry is inert and pruned', () => {
    const before = buildQueue(
        [row({ front: 'a', due: '2026-01-01' }), row({ front: 'b' })],
        'due',
        '2026-01-05',
        false,
    )
    const pending = new Map([[itemKey(before[0]), pendingDue(before[0])]])
    // the write landed: card a is due in the future, so it left the due queue
    const after = buildQueue(
        [row({ front: 'a', due: '2026-01-09' }), row({ front: 'b' })],
        'due',
        '2026-01-05',
        false,
    )
    expect(withoutPending(after, pending).map(it => it.r.note.front)).toEqual([
        'b',
    ])
    expect(livePending(after, pending).size).toBe(0)
    // a later row shifting into index 0 (card a deleted) is not hidden by the landed entry
    const shifted = buildQueue(
        [row({ front: 'b' })],
        'due',
        '2026-01-05',
        false,
    )
    expect(
        withoutPending(shifted, livePending(after, pending)).map(
            it => it.r.note.front,
        ),
    ).toEqual(['b'])
})

test('livePending returns the same map when every entry is still pending', () => {
    const q = buildQueue(
        [row({ front: 'a', due: '2026-01-01' })],
        'due',
        '2026-01-05',
        false,
    )
    const pending = new Map([[itemKey(q[0]), pendingDue(q[0])]])
    expect(livePending(q, pending)).toBe(pending)
})

test('bidirectional: a pending forward grade leaves the reverse entry showing', () => {
    const q = buildQueue(
        [row({ front: 'a', due: null, dueBack: null })],
        'due',
        '2026-01-05',
        false,
        true,
    )
    const pending = new Map([[itemKey(q[0]), pendingDue(q[0])]])
    expect(withoutPending(q, pending).map(it => it.dir)).toEqual(['rev'])
})

// ── reindexPendingAfterDelete: a delete under an in-flight grade keeps hiding the right card ───

test('reindexPendingAfterDelete drops the deleted row and shifts higher entries down', () => {
    const pending = new Map<string, unknown>([
        ['1:fwd', null],
        ['3:fwd', '2026-10-01'],
        ['3:rev', null],
        ['5:fwd', null],
    ])
    const out = reindexPendingAfterDelete(pending, 3)
    expect([...out]).toEqual([
        ['1:fwd', null],
        ['4:fwd', null],
    ])
})

test('reindexPendingAfterDelete returns the same map when nothing is pending', () => {
    const empty = new Map<string, unknown>()
    expect(reindexPendingAfterDelete(empty, 0)).toBe(empty)
})

const deck = (n: number) =>
    buildQueue(
        Array.from({ length: n }, (_, i) => row({ front: `q${i}` })),
        'due',
        '2026-05-30',
        true,
    )

test('shuffleQueue keeps every card exactly once', () => {
    const q = deck(40)
    const s = shuffleQueue(q, 12345)
    expect(s.length).toBe(40)
    expect(new Set(s.map(itemKey))).toEqual(new Set(q.map(itemKey)))
})

test('shuffleQueue actually reorders, and differently per seed', () => {
    const q = deck(40)
    const a = shuffleQueue(q, 1).map(it => it.index)
    const b = shuffleQueue(q, 2).map(it => it.index)
    expect(a).not.toEqual(q.map(it => it.index))
    expect(a).not.toEqual(b)
})

test('shuffleQueue is stable for one seed: a tab switch deals the same order', () => {
    const q = deck(20)
    expect(shuffleQueue(q, 99).map(itemKey)).toEqual(
        shuffleQueue(q, 99).map(itemKey),
    )
})

test('shuffleQueue: a card leaving the queue keeps the rest in their order', () => {
    const q = deck(20)
    const full = shuffleQueue(q, 7).map(itemKey)
    const graded = full[0]
    const after = shuffleQueue(
        q.filter(it => itemKey(it) !== graded),
        7,
    ).map(itemKey)
    expect(after).toEqual(full.slice(1))
})

test('shuffleQueue spreads the first card across the deck over many seeds', () => {
    const q = deck(10)
    const firsts = new Set<number>()
    for (let seed = 0; seed < 200; seed++)
        firsts.add(shuffleQueue(q, seed)[0].index)
    expect(firsts.size).toBe(10)
})

test('loadSession: a saved session without a shuffle field reads as deck order', () => {
    saveSession('deck-no-shuffle.base.jsonl', {
        cram: false,
        pos: 0,
        good: 0,
        hard: 0,
        easy: 0,
        retired: [],
    })
    expect(loadSession('deck-no-shuffle.base.jsonl').shuffle ?? null).toBeNull()
    saveSession('deck-shuffled.base.jsonl', { ...emptySession(), shuffle: 42 })
    expect(loadSession('deck-shuffled.base.jsonl').shuffle).toBe(42)
})
