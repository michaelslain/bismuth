import type { ReviewResponse, SchedulingInfo } from './types'
import { addDaysISO, isRealISODate } from '../dates'
import {
    daysBetween,
    FUZZ,
    intervalFor,
    MAX_RETENTION,
    memoryFromSm2,
    MIN_RETENTION,
    nextMemory,
    type MemoryState,
} from './fsrs'

export const BASE_EASE = 250
const EASY_BONUS = 1.3
const LAPSES_INTERVAL_CHANGE = 0.5
const MAX_INTERVAL = 36525
const MIN_EASE = 130
const EASE_STEP = 20

export type SrsScheduler = 'sm2' | 'fsrs'

/** Tunable scheduling parameters (settings.srs). Field names match the schema so the
 *  backend's appConfig.srs is itself a valid SrsConfig (identity mapping). */
export interface SrsConfig {
    scheduler: SrsScheduler // which algorithm a review runs; the ease/interval keys below are SM-2 only
    desiredRetention: number // FSRS: chance of recall a card is scheduled to come back at
    baseEase: number // starting ease for a new card
    easyBonus: number // extra interval multiplier on an "easy" review
    lapsesIntervalChange: number // interval multiplier on a "hard" review
    minEase: number // floor on ease
    easeStep: number // ease change per review
    easyGraduatingInterval: number // days until next review when a new card is rated "easy"
    goodGraduatingInterval: number // days until next review when a new card is rated "good"/"hard"
}

/** Defaults equal to the historic hardcoded constants — used when no config is passed
 *  (keeps tests and non-server callers behaving exactly as before). */
export const DEFAULT_SRS: SrsConfig = {
    scheduler: 'sm2',
    desiredRetention: 0.9,
    baseEase: BASE_EASE,
    easyBonus: EASY_BONUS,
    lapsesIntervalChange: LAPSES_INTERVAL_CHANGE,
    minEase: MIN_EASE,
    easeStep: EASE_STEP,
    easyGraduatingInterval: 4,
    goodGraduatingInterval: 1,
}

/**
 * Compute the next schedule for a single sub-card.
 * `prev` is null for a brand-new card.
 */
export function schedule(
    prev: SchedulingInfo | null,
    response: ReviewResponse,
    today: string,
    cfg: SrsConfig = DEFAULT_SRS,
): SchedulingInfo {
    if (cfg.scheduler === 'fsrs') return scheduleFsrs(prev, response, today, cfg)
    // Under SM-2 a forgotten card is a hard one.
    const graded = response === 'again' ? 'hard' : response
    const { interval, ease } =
        prev === null
            ? scheduleNew(graded, cfg)
            : scheduleExisting(prev, graded, cfg)

    const clampedInterval = Math.max(1, Math.min(interval, MAX_INTERVAL))
    return {
        due: addDaysISO(today, clampedInterval),
        interval: clampedInterval,
        ease,
    }
}

export const round4 = (x: number) => Math.round(x * 10000) / 10000

function memoryOf(prev: SchedulingInfo): MemoryState | null {
    const { stability: s, difficulty: d } = prev
    if (
        typeof s === 'number' &&
        typeof d === 'number' &&
        Number.isFinite(s) &&
        Number.isFinite(d) &&
        s > 0 &&
        d >= 1 &&
        d <= 10
    )
        return { stability: s, difficulty: d }
    return memoryFromSm2(prev.interval, prev.ease)
}

function scheduleFsrs(
    prev: SchedulingInfo | null,
    response: ReviewResponse,
    today: string,
    cfg: SrsConfig,
): SchedulingInfo {
    const known =
        prev !== null && /^\d{4}-\d{2}-\d{2}$/.test(prev.due) && isRealISODate(prev.due)
            ? prev
            : null
    const memory = known ? memoryOf(known) : null
    const interval = known && Number.isFinite(known.interval) ? known.interval : 0
    const elapsed = known
        ? Math.max(0, daysBetween(addDaysISO(known.due, -interval), today) || 0)
        : 0
    const next = nextMemory(memory, response, elapsed)
    const days = intervalFor(next.stability, cfg.desiredRetention)
    return {
        due: addDaysISO(today, days),
        interval: days,
        ease: prev !== null && Number.isFinite(prev.ease) ? prev.ease : cfg.baseEase,
        stability: round4(next.stability),
        difficulty: round4(next.difficulty),
    }
}

function scheduleNew(
    response: ReviewResponse,
    cfg: SrsConfig,
): { interval: number; ease: number } {
    if (response === 'easy') {
        return {
            interval: cfg.easyGraduatingInterval,
            ease: cfg.baseEase + cfg.easeStep,
        }
    }
    return { interval: cfg.goodGraduatingInterval, ease: cfg.baseEase }
}

function scheduleExisting(
    prev: SchedulingInfo,
    response: ReviewResponse,
    cfg: SrsConfig,
): { interval: number; ease: number } {
    let ease = prev.ease
    let interval: number

    if (response === 'hard') {
        ease = Math.max(cfg.minEase, ease - cfg.easeStep)
        interval = Math.max(
            1,
            Math.round(prev.interval * cfg.lapsesIntervalChange),
        )
    } else if (response === 'good') {
        interval = Math.round(prev.interval * (ease / 100))
    } else {
        ease = ease + cfg.easeStep
        interval = Math.round(prev.interval * (ease / 100) * cfg.easyBonus)
    }

    return { interval, ease }
}

/** Matches a full SR scheduling comment, e.g. <!--SR:!2026-06-01,4,270-->. The form every
 *  Obsidian spaced-repetition reader understands. */
export const SR_COMMENT_RE = /<!--SR:(?:!\d{4}-\d{2}-\d{2},\d+,\d+)+-->/

const MEMORY_PAIR = String.raw`\d+(?:\.\d+)?,\d+(?:\.\d+)?`
const FSRS_BODY = String.raw`(?:${MEMORY_PAIR}|x)(?:;(?:${MEMORY_PAIR}|x))*`

/** Matches the memory comment that follows the SR comment on the same line, e.g.
 *  <!--FSRS:8.2956,1-->: one `stability,difficulty` per SR entry in order, `;` between them and
 *  `x` for an entry with none. Only written under fsrs. */
export const FSRS_COMMENT_RE = new RegExp(`<!--FSRS:${FSRS_BODY}-->`)

const FSRS_COMMENT_G = new RegExp(FSRS_COMMENT_RE.source, 'g')
const SR_COMMENT_G = new RegExp(SR_COMMENT_RE.source, 'g')

const SCHEDULE_ENTRY_RE = /!(\d{4}-\d{2}-\d{2}),(\d+),(\d+)/g

/** `line` without its SR and FSRS comments (wherever each sits) and trailing space. */
export function stripScheduling(line: string): string {
    return line.replace(SR_COMMENT_G, '').replace(FSRS_COMMENT_G, '').trimEnd()
}

/** Parse the `<!--SR:..-->` comment (and the `<!--FSRS:..-->` one beside it) found anywhere in
 *  `text` into schedule entries. A memory pair that does not fit its entry's interval is kept
 *  as written; the review decides whether to trust it (see `memoryFits`). */
export function parseScheduling(text: string): SchedulingInfo[] {
    const m = text.match(SR_COMMENT_RE)
    if (!m) return []
    const memory = text.match(FSRS_COMMENT_RE)
    const pairs = memory ? memory[0].slice('<!--FSRS:'.length, -'-->'.length).split(';') : []
    const entries: SchedulingInfo[] = []
    let e: RegExpExecArray | null
    SCHEDULE_ENTRY_RE.lastIndex = 0
    while ((e = SCHEDULE_ENTRY_RE.exec(m[0])) !== null) {
        const info: SchedulingInfo = {
            due: e[1],
            interval: Number(e[2]),
            ease: Number(e[3]),
        }
        const pair = pairs[entries.length]
        if (pair !== undefined && pair !== 'x') {
            const [stability, difficulty] = pair.split(',').map(Number)
            info.stability = stability
            info.difficulty = difficulty
        }
        entries.push(info)
    }
    return entries
}

/** Whether a stored stability could have produced `interval` at a retention the setting allows. */
export function memoryFits(interval: number, stability: number): boolean {
    return (
        interval >= intervalFor(stability, MAX_RETENTION) * (1 - FUZZ) - 1 &&
        interval <= intervalFor(stability, MIN_RETENTION) * (1 + FUZZ) + 1
    )
}

/** `info` with a memory pair that does not fit its interval dropped, so the review reseeds. */
export function trustedScheduling(info: SchedulingInfo | null): SchedulingInfo | null {
    if (!info || info.stability === undefined || info.difficulty === undefined) return info
    if (memoryFits(info.interval, info.stability)) return info
    const rest = { ...info }
    delete rest.stability
    delete rest.difficulty
    return rest
}

/** Serialize schedule entries into the `<!--SR:..-->` comment, followed by the `<!--FSRS:..-->`
 *  one when any entry carries a memory pair. */
export function formatScheduling(entries: SchedulingInfo[]): string {
    if (entries.length === 0) return ''
    const sr = `<!--SR:${entries.map(s => `!${s.due},${s.interval},${s.ease}`).join('')}-->`
    const pairs = entries.map(s =>
        Number.isFinite(s.stability) && Number.isFinite(s.difficulty)
            ? `${s.stability},${s.difficulty}`
            : 'x',
    )
    return pairs.every(p => p === 'x') ? sr : `${sr}<!--FSRS:${pairs.join(';')}-->`
}
