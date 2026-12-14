// End to end for flashcard scheduling: an Anki package built by the test goes through
// `bismuth import anki`, `bismuth base validate` and `bismuth card review`, and every row and every
// FSRS date is checked against numbers written out here.
//
// The FSRS expectations come from the formulas in the flashcard-scheduling research notes
// (FSRS-6, ts-fsrs 6 `FSRS6Algorithm`, fsrs-rs `memory_state_from_sm2_scalar`), transcribed below.
// This file never imports core/src/srs/fsrs.ts: a test that asked the scheduler for its own answer
// would prove nothing.
//
// Today: the CLI stamps each review's day into the card's review log, so the test reads "today"
// back from that log instead of from its own clock. Every package date is a fixed day in 2026, so
// nothing else here depends on the date or the time zone. The package declares `creationOffset: 0`
// (UTC) and every revlog timestamp is noon UTC, so Anki's day arithmetic does not read the zone
// either.
import { expect } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApkg, type RawCard, type RawRevlog } from '../../core/test/ankiImport/buildApkg'
import { isolateCliEnv, spawnCli, test } from './cliHarness'

isolateCliEnv()

// ── FSRS-6 written out from the research notes (fsrs.md section 1 and 4) ─────────────────────

const W = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629,
    1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]
const decay = -W[20]
const factor = Math.pow(0.9, 1 / decay) - 1
const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi)
const round4 = (x: number) => Math.round(x * 10000) / 10000
type Memory = { s: number; d: number }
type Grade = 'again' | 'hard' | 'good' | 'easy'
const G = { again: 1, hard: 2, good: 3, easy: 4 }

const d0 = (g: number) => W[4] - Math.exp((g - 1) * W[5]) + 1

/** The memory after one review; `prev` null for a first review, `t` the whole days since the last. */
function step(prev: Memory | null, grade: Grade, t: number): Memory {
    const g = G[grade]
    if (!prev) return { s: clamp(W[g - 1], 0.001, 36500), d: clamp(d0(g), 1, 10) }
    const { s, d } = prev
    const r = Math.pow(1 + (factor * t) / s, decay)
    let next: number
    if (g === 1) {
        const fail = clamp(W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp((1 - r) * W[14]), 0.001, 36500)
        next = Math.min(s, fail)
    } else {
        const gain =
            Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp((1 - r) * W[10]) - 1) * (g === 2 ? W[15] : 1) * (g === 4 ? W[16] : 1)
        next = clamp(s * (1 + gain), 0.001, 36500)
    }
    const damped = d + (-W[6] * (g - 3) * (10 - d)) / 9
    return { s: next, d: clamp(W[7] * d0(4) + (1 - W[7]) * damped, 1, 10) }
}

/** Whole days until recall falls to `retention`. */
const intervalOf = (s: number, retention: number) =>
    clamp(Math.round((s / factor) * (Math.pow(retention, 1 / decay) - 1)), 1, 36500)

/** Memory seeded from an SM-2 card (fsrs-rs `memory_state_from_sm2_scalar`, retention 0.9). */
function seed(interval: number, ease: number): Memory {
    const s = interval
    const d = 11 - (ease / 100 - 1) / (Math.exp(W[8]) * Math.pow(s, -W[9]) * Math.expm1(0.1 * W[10]))
    return { s, d: clamp(d, 1, 10) }
}

// ── dates, with no local time anywhere ───────────────────────────────────────────────────────

const noon = (day: string) => Date.parse(`${day}T12:00:00Z`)
const addDays = (day: string, n: number) => new Date(noon(day) + n * 86_400_000).toISOString().slice(0, 10)
const between = (a: string, b: string) => Math.round((noon(b) - noon(a)) / 86_400_000)

const CREATED = '2025-01-01'
/** Anki counts a review card's due date in days from the collection's creation day. */
const dueDay = (day: string) => between(CREATED, day)

// ── the package: what Anki held ──────────────────────────────────────────────────────────────

const basic = {
    id: 10,
    name: 'Basic',
    kind: 'standard' as const,
    fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{FrontSide}}<hr id=answer>{{Back}}' }],
}
const reversed = {
    id: 11,
    name: 'Basic (and reversed card)',
    kind: 'standard' as const,
    fields: ['Front', 'Back'],
    templates: [
        { name: 'Card 1', front: '{{Front}}', back: '{{FrontSide}}<hr id=answer>{{Back}}' },
        { name: 'Card 2', front: '{{Back}}', back: '{{FrontSide}}<hr id=answer>{{Front}}' },
    ],
}
const cloze = {
    id: 12,
    name: 'Cloze',
    kind: 'cloze' as const,
    fields: ['Text', 'Extra'],
    templates: [{ name: 'Cloze', front: '{{cloze:Text}}', back: '{{cloze:Text}}<br>{{Extra}}' }],
}

const rev = (id: number, cid: number, day: string, ease: number, type: number): RawRevlog => ({
    id: noon(day) + id,
    cid,
    ease,
    type,
})
const reviewCard = (id: number, nid: number, did: number, due: string, ivl: number, factor: number, extra: Partial<RawCard> = {}): RawCard => ({
    id,
    nid,
    did,
    ord: 0,
    type: 2,
    queue: 2,
    due: dueDay(due),
    ivl,
    factor,
    ...extra,
})
const fresh = (id: number, nid: number, did: number, ord = 0): RawCard => ({ id, nid, did, ord, type: 0, queue: 0, due: id, ivl: 0, factor: 0 })

const FSRS_CARD = { due: '2026-06-01', interval: 30, s: 30.5, d: 5.4 }
const PLAIN_CARD = { due: '2026-05-20', interval: 10 }
const LAPSED_DUE = '2026-03-03'
const LAPSED_LOG: [string, Grade][] = [
    ['2026-01-10', 'good'],
    ['2026-01-11', 'good'],
    ['2026-01-20', 'good'],
    ['2026-03-01', 'again'],
]
const CAT = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
const PURR = new Uint8Array([73, 68, 51, 4, 5, 6])

function buildPackage(): string {
    const spec: Parameters<typeof buildApkg>[0] = {
        format: 'anki21b',
        crt: noon(CREATED) / 1000 - 8 * 3600,
        creationOffset: 0,
        decks: [
            { id: 1, name: 'Spanish::Verbs' },
            { id: 2, name: 'Science::Biology' },
            { id: 3, name: 'Science' },
        ],
        notetypes: [basic, reversed, cloze],
        notes: [
            { id: 1, notetypeId: 10, fields: ['hola <b>amigo</b>', 'hello'], tags: ['greet'] },
            { id: 2, notetypeId: 11, fields: ['perro', 'dog'], tags: [] },
            { id: 3, notetypeId: 10, fields: ['ser', 'to be'], tags: [] },
            { id: 4, notetypeId: 10, fields: ['estar', 'to be here'], tags: [] },
            { id: 5, notetypeId: 12, fields: ['The {{c1::heart}} pumps {{c2::blood}}', 'organs'], tags: [] },
            { id: 6, notetypeId: 10, fields: ['derivative of \\(x^2\\)', '\\(2x\\)'], tags: [] },
            { id: 7, notetypeId: 10, fields: ['this <img src="cat.png"> animal', 'meow [sound:purr.mp3]'], tags: [] },
        ],
        cards: [
            // Scheduled with FSRS in Anki: its own stability and difficulty ride in `data`.
            reviewCard(101, 1, 1, FSRS_CARD.due, FSRS_CARD.interval, 2300, { data: JSON.stringify({ s: FSRS_CARD.s, d: FSRS_CARD.d }) }),
            reviewCard(102, 2, 1, PLAIN_CARD.due, PLAIN_CARD.interval, 2500),
            { ...fresh(103, 2, 1, 1), due: 2 },
            // Lapsed: a day-learning card after a failed review.
            reviewCard(104, 3, 1, LAPSED_DUE, 2, 2100, { type: 3, queue: 3 }),
            reviewCard(105, 4, 1, '2026-07-01', 5, 2500, { queue: -1 }),
            { ...fresh(106, 5, 2, 0), due: 3 },
            { ...fresh(107, 5, 2, 1), due: 4 },
            { ...fresh(108, 6, 3), due: 5 },
            { ...fresh(109, 7, 3), due: 6 },
        ],
        revlog: [
            rev(1, 101, '2026-03-20', 3, 0),
            rev(2, 101, '2026-04-10', 3, 1),
            rev(3, 101, addDays(FSRS_CARD.due, -FSRS_CARD.interval), 3, 1),
            rev(4, 102, '2026-05-01', 3, 0),
            rev(5, 102, addDays(PLAIN_CARD.due, -PLAIN_CARD.interval), 3, 1),
            ...LAPSED_LOG.map(([day, g], i) => rev(10 + i, 104, day, G[g], i === 0 ? 0 : i === 3 ? 2 : 1)),
        ],
        media: { 'cat.png': CAT, 'purr.mp3': PURR },
    }
    const path = join(mkdtempSync(join(tmpdir(), 'bismuth-anki-e2e-pkg-')), 'e2e.apkg')
    writeFileSync(path, buildApkg(spec))
    return path
}

// ── helpers over the vault ───────────────────────────────────────────────────────────────────

const VERBS = 'Anki/Spanish/Verbs.base.jsonl'
const SUSPENDED = 'Anki/Spanish/Verbs (suspended).base.jsonl'
const BIOLOGY = 'Anki/Science/Biology.base.jsonl'
const SCIENCE = 'Anki/Science.base.jsonl'

function vault(scheduler: 'fsrs' | 'sm2'): string {
    const dir = mkdtempSync(join(tmpdir(), 'bismuth-anki-e2e-'))
    setScheduler(dir, scheduler)
    return dir
}
const setScheduler = (v: string, scheduler: 'fsrs' | 'sm2') =>
    writeFileSync(join(v, '.settings'), `srs:\n  scheduler: ${scheduler}\n  desiredRetention: 0.9\n`)
const rows = (v: string, rel: string): Record<string, any>[] =>
    readFileSync(join(v, rel), 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(1)
        .map(l => JSON.parse(l))
const rowOf = (v: string, rel: string, front: string) => {
    const i = rows(v, rel).findIndex(r => r.front === front)
    if (i < 0) throw new Error(`no row with front ${JSON.stringify(front)} in ${rel}`)
    return { index: i, row: rows(v, rel)[i] }
}
const files = (root: string, dir = ''): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true })
        .flatMap(e => {
            const rel = dir ? `${dir}/${e.name}` : e.name
            return e.isDirectory() ? files(root, rel) : [rel]
        })
        .filter(f => f !== '.settings')
        .sort()
const importInto = (v: string, pkg: string) => spawnCli(['import', 'anki', pkg, '--vault', v])
async function review(v: string, rel: string, index: number, response: Grade) {
    const r = await spawnCli(['card', 'review', '--file', rel, '--index', String(index), '--response', response, '--vault', v])
    expect(r.code, r.err).toBe(0)
}
/** The log cell as [day, grade] pairs. */
const logOf = (row: Record<string, any>): [string, string][] =>
    String(row.dueReviews ?? '')
        .split(' ')
        .filter(Boolean)
        .map(e => e.split(':') as [string, string])
const replay = (log: [string, string][]): Memory | null => {
    let m: Memory | null = null
    let last: string | null = null
    for (const [day, g] of log) {
        m = step(m, g as Grade, last === null ? 0 : between(last, day))
        last = day
    }
    return m
}
/** Everything a reviewed FSRS row must hold given the memory before and after. */
function expectFsrsRow(row: Record<string, any>, today: string, next: Memory) {
    const days = intervalOf(next.s, 0.9)
    expect(row.interval).toBe(days)
    expect(row.due).toBe(addDays(today, days))
    expect(row.dueStability).toBe(round4(next.s))
    expect(row.dueDifficulty).toBe(round4(next.d))
    expect(Number.isFinite(row.dueStability) && Number.isFinite(row.dueDifficulty)).toBe(true)
}

test('anki package to fsrs reviews to sm2 and back, checked against numbers written out here', async () => {
    const v = vault('fsrs')
    const pkg = buildPackage()
    const imp = await importInto(v, pkg)
    expect(imp.code, imp.err).toBe(0)
    expect(JSON.parse(imp.out)).toMatchObject({ into: 'Anki', cards: 9, reviews: 9, media: { copied: 2, reused: 0, missing: [] }, skipped: {} })

    // Where everything landed: nested decks as folders, the suspended card in its own base.
    expect(files(v)).toEqual(
        [VERBS, SUSPENDED, BIOLOGY, SCIENCE, 'attachments/cat.png', 'attachments/purr.mp3'].sort(),
    )
    expect(new Uint8Array(readFileSync(join(v, 'attachments/cat.png')))).toEqual(CAT)
    expect(new Uint8Array(readFileSync(join(v, 'attachments/purr.mp3')))).toEqual(PURR)
    for (const base of [VERBS, SUSPENDED, BIOLOGY, SCIENCE]) {
        expect(readFileSync(join(v, base), 'utf8').split('\n')[0]).toBe('{"type":"base","view":"flashcards"}')
    }

    // A card Anki scheduled with FSRS keeps Anki's own memory, and the history it had.
    const fsrsCard = rowOf(v, VERBS, 'hola **amigo**')
    expect(fsrsCard.row).toMatchObject({
        back: 'hello',
        due: FSRS_CARD.due,
        interval: 30,
        ease: 230,
        dueStability: 30.5,
        dueDifficulty: 5.4,
        tags: ['greet'],
    })
    expect(logOf(fsrsCard.row)).toEqual([
        ['2026-03-20', 'good'],
        ['2026-04-10', 'good'],
        [addDays(FSRS_CARD.due, -30), 'good'],
    ])

    // A card with no FSRS data gets its memory by replaying its history.
    const plain = rowOf(v, VERBS, 'perro')
    const plainLog: [string, Grade][] = [
        ['2026-05-01', 'good'],
        [addDays(PLAIN_CARD.due, -10), 'good'],
    ]
    const plainMemory = replay(plainLog)!
    expect(plain.row).toMatchObject({ back: 'dog', due: PLAIN_CARD.due, interval: 10, ease: 250 })
    expect(plain.row.dueStability).toBe(round4(plainMemory.s))
    expect(plain.row.dueDifficulty).toBe(round4(plainMemory.d))

    // The reverse side of a reversed note was never reviewed: new, nothing scheduled.
    expect(rowOf(v, VERBS, 'dog').row).toEqual({ front: 'dog', back: 'perro' })

    // The lapsed card: relearning, due where Anki said, memory from its history ending in a lapse.
    const lapsedMemory = replay(LAPSED_LOG)!
    const lapsed = rowOf(v, VERBS, 'ser').row
    expect(lapsed).toMatchObject({ back: 'to be', due: LAPSED_DUE, interval: 2, ease: 210 })
    expect(lapsed.dueStability).toBe(round4(lapsedMemory.s))
    expect(lapsed.dueDifficulty).toBe(round4(lapsedMemory.d))
    expect(logOf(lapsed)).toEqual(LAPSED_LOG)
    // The lapse cut the stability below where three good reviews had put it.
    expect(lapsedMemory.s).toBeLessThan(replay(LAPSED_LOG.slice(0, 3))!.s)

    // The suspended card sits apart, scheduled as it was, with no history to replay.
    expect(rows(v, SUSPENDED)).toEqual([{ front: 'estar', back: 'to be here', due: '2026-07-01', interval: 5, ease: 250 }])

    // A cloze note is two new cards; the front hides what the back shows.
    const clozes = rows(v, BIOLOGY)
    expect(clozes).toHaveLength(2)
    for (const c of clozes) {
        expect(Object.keys(c).sort()).toEqual(['back', 'front'])
        expect(c.front).not.toMatch(/\{\{|heart.*blood|blood.*heart/)
    }
    expect(clozes[0].front).toContain('blood')
    expect(clozes[0].front).not.toContain('heart')
    expect(clozes[0].back).toContain('heart')
    expect(clozes[1].front).toContain('heart')
    expect(clozes[1].front).not.toContain('blood')
    expect(clozes[1].back).toContain('blood')

    // Math and media come out as the vault writes them: LaTeX, embeds, no HTML, no sound tags.
    expect(rowOf(v, SCIENCE, 'derivative of $x^2$').row).toEqual({ front: 'derivative of $x^2$', back: '$2x$' })
    expect(rowOf(v, SCIENCE, 'this ![[attachments/cat.png]] animal').row).toEqual({
        front: 'this ![[attachments/cat.png]] animal',
        back: 'meow ![[attachments/purr.mp3]]',
    })
    for (const base of [VERBS, SUSPENDED, BIOLOGY, SCIENCE]) {
        expect(readFileSync(join(v, base), 'utf8')).not.toMatch(/<[a-z]+[ >]|\{\{c\d|\[sound:/)
    }

    // Every written base is valid.
    const checks = await Promise.all([VERBS, SUSPENDED, BIOLOGY, SCIENCE].map(b => spawnCli(['base', 'validate', b, '--vault', v])))
    for (const c of checks) {
        expect(c.code, c.err + c.out).toBe(0)
        expect(JSON.parse(c.out)).toEqual({ ok: true, errors: [] })
    }

    // fsrs: the FSRS card forgotten (again). The day it ran is the one the CLI stamped into the log.
    await review(v, VERBS, fsrsCard.index, 'again')
    let after = rowOf(v, VERBS, 'hola **amigo**').row
    const logA = logOf(after)
    expect(logA).toHaveLength(4)
    expect(logA[3][1]).toBe('again')
    const dayA = logA[3][0]
    const elapsedA = between(addDays(FSRS_CARD.due, -30), dayA)
    const nextA = step({ s: FSRS_CARD.s, d: FSRS_CARD.d }, 'again', elapsedA)
    expectFsrsRow(after, dayA, nextA)
    expect(after.ease).toBe(230)
    // Forgetting cut the stability well below what it was, and the card is due much sooner.
    expect(nextA.s).toBeLessThan(FSRS_CARD.s / 2)
    expect(after.interval).toBeLessThan(30)
    const intervalA: number = after.interval

    // fsrs: the other imported card remembered (good).
    await review(v, VERBS, plain.index, 'good')
    const afterB = rowOf(v, VERBS, 'perro').row
    const logB = logOf(afterB)
    expect(logB).toHaveLength(3)
    expect(logB[2][1]).toBe('good')
    // the next review starts from the pair as stored, 4 decimals
    const storedB = { s: round4(plainMemory.s), d: round4(plainMemory.d) }
    const nextB = step(storedB, 'good', between(addDays(PLAIN_CARD.due, -10), logB[2][0]))
    expectFsrsRow(afterB, logB[2][0], nextB)
    expect(afterB.interval).toBeGreaterThan(10)

    // The review of one card left its neighbours' bytes alone.
    expect(rowOf(v, VERBS, 'ser').row).toEqual(lapsed)

    // sm2: the memory columns are gone, the log grew by one, the dates follow the SM-2 rule.
    setScheduler(v, 'sm2')
    await review(v, VERBS, fsrsCard.index, 'good')
    after = rowOf(v, VERBS, 'hola **amigo**').row
    const logS = logOf(after)
    expect(logS).toHaveLength(5)
    expect(logS[4][1]).toBe('good')
    expect(after).not.toHaveProperty('dueStability')
    expect(after).not.toHaveProperty('dueDifficulty')
    expect(after.ease).toBe(230)
    expect(after.interval).toBe(Math.max(1, Math.round(intervalA * 2.3)))
    expect(after.due).toBe(addDays(logS[4][0], after.interval))

    // fsrs again: no stale 30.5 and no NaN. With the columns gone, the log seeds the memory.
    setScheduler(v, 'fsrs')
    await review(v, VERBS, fsrsCard.index, 'good')
    after = rowOf(v, VERBS, 'hola **amigo**').row
    const logF = logOf(after)
    expect(logF).toHaveLength(6)
    const dayF = logF[5][0]
    const seeded = replay(logS)!
    const elapsedF = between(logS[4][0], dayF)
    expectFsrsRow(after, dayF, step(seeded, 'good', elapsedF))
    expect(after.dueStability).not.toBe(FSRS_CARD.s)
}, 20_000)

test('a card switched fsrs, sm2, fsrs never holds NaN or an old stability', async () => {
    const v = vault('fsrs')
    expect((await importInto(v, buildPackage())).code).toBe(0)
    const NEW = 'derivative of $x^2$'
    const idx = rowOf(v, SCIENCE, NEW).index

    // fsrs: a first review is a seed-free start from the grade's own numbers (again: S0 = w0).
    await review(v, SCIENCE, idx, 'again')
    let row = rowOf(v, SCIENCE, NEW).row
    const first = step(null, 'again', 0)
    expect(first.s).toBe(W[0])
    expect(row.interval).toBe(1)
    expect(row.dueStability).toBe(round4(first.s))
    expect(row.dueDifficulty).toBe(round4(first.d))
    const today = addDays(row.due, -row.interval)
    expect(row.due).toBe(addDays(today, 1))

    // sm2: ease 250 times a 1 day interval is 2.5, which rounds to 3; the memory is dropped.
    setScheduler(v, 'sm2')
    await review(v, SCIENCE, idx, 'good')
    row = rowOf(v, SCIENCE, NEW).row
    expect(row).not.toHaveProperty('dueStability')
    expect(row).not.toHaveProperty('dueDifficulty')
    expect(row).toMatchObject({ interval: 3, ease: 250 })
    const sm2Day = addDays(row.due, -3)
    expect(between(today, sm2Day)).toBeLessThanOrEqual(1)

    // fsrs: the memory is seeded from interval 3 and ease 250, then stepped. Reviewed the day the
    // SM-2 review set (or a day later when the clock crossed midnight in between), never from 0.212.
    setScheduler(v, 'fsrs')
    await review(v, SCIENCE, idx, 'good')
    row = rowOf(v, SCIENCE, NEW).row
    const seededMemory = seed(3, 250)
    expect(seededMemory.s).toBe(3)
    const finalDay = addDays(row.due, -row.interval)
    const next = step(seededMemory, 'good', between(sm2Day, finalDay))
    expectFsrsRow(row, finalDay, next)
    expect(row.dueStability).not.toBe(round4(first.s))
    expect(row.dueStability).toBeGreaterThanOrEqual(3)
}, 20_000)
