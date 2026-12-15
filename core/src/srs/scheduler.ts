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

/** The ease a card carries when it has none. FSRS never grows it, but the `ease` column is still
 *  written, and `memoryFromSm2(interval, ease)` seeds a card that has only that column. */
export const BASE_EASE = 250

/** Tunable scheduling parameters (settings.srs). Field names match the schema so the
 *  backend's appConfig.srs is itself a valid SrsConfig (identity mapping). */
export interface SrsConfig {
    desiredRetention: number // chance of recall a card is scheduled to come back at
}

/** Defaults used when no config is passed (tests and non-server callers). */
export const DEFAULT_SRS: SrsConfig = {
    desiredRetention: 0.9,
}

/**
 * Compute the next schedule for a single sub-card with FSRS.
 * `prev` is null for a brand-new card.
 */
export function schedule(
    prev: SchedulingInfo | null,
    response: ReviewResponse,
    today: string,
    cfg: SrsConfig = DEFAULT_SRS,
): SchedulingInfo {
    return scheduleFsrs(prev, response, today, cfg)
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
        ease: prev !== null && Number.isFinite(prev.ease) ? prev.ease : BASE_EASE,
        stability: round4(next.stability),
        difficulty: round4(next.difficulty),
    }
}

/** Matches a full SR scheduling comment, e.g. <!--SR:!2026-06-01,4,270-->. The form every
 *  Obsidian spaced-repetition reader understands. */
export const SR_COMMENT_RE = /<!--SR:(?:!\d{4}-\d{2}-\d{2},\d+,\d+)+-->/

const MEMORY_PAIR = String.raw`\d+(?:\.\d+)?,\d+(?:\.\d+)?`
const FSRS_BODY = String.raw`(?:${MEMORY_PAIR}|x)(?:;(?:${MEMORY_PAIR}|x))*`

/** Matches the memory comment that follows the SR comment on the same line, e.g.
 *  <!--FSRS:8.2956,1-->: one `stability,difficulty` per SR entry in order, `;` between them and
 *  `x` for an entry with none. */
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
