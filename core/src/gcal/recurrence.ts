// core/src/gcal/recurrence.ts
// Pure translation between Bismuth's recurrence model and Google's RRULE. Phase 3 supports
// the common frequencies (daily / weekly / biweekly / monthly, with an optional weekday set
// and an end date). A rule the model cannot express (YEARLY, COUNT-bounded, multi-rule,
// RDATE/EXDATE, arbitrary INTERVAL, "the second Tuesday") returns null from parsing → the caller
// skips the event, never flattens it. `seriesId` is a local grouping id, NOT synced content, so
// it's excluded from change-detection signatures.
import { weekdayOf, type Recurrence, type RecurrenceType } from '../bases/recurrence'

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const RULE_PARTS = ['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'UNTIL', 'WKST']
const compact = (d: string) => d.replace(/-/g, '')

/** The timezone's UTC offset (ms) at a given instant, via Intl. 0 if the tz is unknown. */
function tzOffsetMs(timeZone: string, at: Date): number {
    try {
        const dtf = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
        })
        const p: Record<string, string> = {}
        for (const part of dtf.formatToParts(at)) p[part.type] = part.value
        const asUTC = Date.UTC(
            +p.year,
            +p.month - 1,
            +p.day,
            +p.hour,
            +p.minute,
            +p.second,
        )
        return asUTC - at.getTime()
    } catch {
        return 0
    }
}

/**
 * RRULE `UNTIL` for a TIMED series: the instant 23:59:59 LOCAL (in `timeZone`) on `endDate`,
 * expressed in UTC. A naive `<endDate>T235959Z` would drop the last occurrence west of UTC
 * (and keep an unwanted one east of it). Returns the compact `YYYYMMDDTHHMMSSZ` form.
 */
function timedUntil(endDate: string, timeZone: string): string {
    const guess = new Date(`${endDate}T23:59:59Z`) // 23:59:59 as if it were UTC
    const utc = new Date(guess.getTime() - tzOffsetMs(timeZone || 'UTC', guess)) // shift to the true UTC instant
    return utc
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}Z$/, 'Z')
}

/** Build a Google `recurrence` array (a single RRULE) from a Bismuth recurrence. */
export function buildRRule(
    rec: Recurrence,
    allDay: boolean,
    timeZone = 'UTC',
): string[] {
    const parts: string[] = []
    if (rec.type === 'daily') parts.push('FREQ=DAILY')
    else if (rec.type === 'monthly') parts.push('FREQ=MONTHLY')
    else {
        parts.push('FREQ=WEEKLY')
        if (rec.type === 'biweekly') parts.push('INTERVAL=2')
        if (rec.daysOfWeek && rec.daysOfWeek.length) {
            const days = [...rec.daysOfWeek]
                .sort((a, b) => a - b)
                .map(d => DAY_CODES[d])
                .join(',')
            parts.push(`BYDAY=${days}`)
            // The model counts fortnights in 7-day blocks from the start date: RRULE weeks that
            // begin on that weekday.
            if (rec.type === 'biweekly')
                parts.push(`WKST=${DAY_CODES[weekdayOf(rec.startDate)]}`)
        }
    }
    if (rec.endDate)
        parts.push(
            `UNTIL=${allDay ? compact(rec.endDate) : timedUntil(rec.endDate, timeZone)}`,
        )
    return [`RRULE:${parts.join(';')}`]
}

/** Whether `recurrence` is the rule `buildRRule` writes for `rec` with only its `WKST` left out, which
 *  is how this calendar once pushed a fortnightly series. Google reads such a rule's weeks as beginning
 *  Monday, so `parseRRule` refuses it where that gives other days than the model's. */
export function lacksOnlyWkst(recurrence: string[], rec: Recurrence, allDay: boolean, timeZone: string): boolean {
    if (recurrence.length !== 1 || !recurrence[0].startsWith('RRULE:') || recurrence[0].includes('WKST=')) return false
    if (rec.type !== 'biweekly') return false
    const parts = (rule: string) =>
        rule.slice('RRULE:'.length).split(';').filter(p => !p.startsWith('WKST=')).sort().join(';')
    return parts(recurrence[0]) === parts(buildRRule(rec, allDay, timeZone)[0])
}

/**
 * The inclusive end date an RRULE `UNTIL` names. A date-only `UNTIL` (an all-day series) is that
 * date. A timed one is a UTC instant — `timedUntil` writes 23:59:59 local, which west of UTC is
 * already the NEXT day in UTC — so it is read back as the calendar date in the series' zone:
 * `timeZone` when Google gave one, else the UTC offset carried by the start's `dateTime`.
 */
function untilDate(until: string, timeZone?: string, startDateTime?: string): string | null {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(until)
    if (!m) return null
    const [, y, mo, d, h, mi, se] = m
    if (h === undefined) return `${y}-${mo}-${d}`
    const at = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +se))
    let offsetMs = 0
    if (timeZone) offsetMs = tzOffsetMs(timeZone, at)
    else {
        const off = /([+-])(\d{2}):(\d{2})$/.exec(startDateTime ?? '')
        if (off) offsetMs = (off[1] === '-' ? -1 : 1) * (+off[2] * 60 + +off[3]) * 60_000
    }
    return new Date(at.getTime() + offsetMs).toISOString().slice(0, 10)
}

/** Parse a Google `recurrence` array into a Bismuth recurrence (null if unsupported).
 *  `timeZone` / `startDateTime` place a timed series' `UNTIL` on its local date (see untilDate). */
export function parseRRule(
    recurrence: string[] | undefined,
    startDate: string,
    seriesId: string,
    timeZone?: string,
    startDateTime?: string,
): Recurrence | null {
    if (!recurrence) return null
    if (recurrence.some(r => r.startsWith('RDATE') || r.startsWith('EXDATE')))
        return null
    const rrules = recurrence.filter(r => r.startsWith('RRULE:'))
    if (rrules.length !== 1) return null // one simple rule only

    const fields = new Map<string, string>()
    for (const kv of rrules[0].slice('RRULE:'.length).split(';')) {
        const [k, v] = kv.split('=')
        if (k && v) fields.set(k.toUpperCase(), v.toUpperCase())
    }
    // Any other part (COUNT, BYSETPOS, BYMONTH, …) changes which days the series falls on.
    for (const key of fields.keys())
        if (!RULE_PARTS.includes(key)) return null

    const freq = fields.get('FREQ')
    const interval = fields.get('INTERVAL')
    let type: RecurrenceType
    if (freq === 'DAILY') type = 'daily'
    else if (freq === 'MONTHLY') type = 'monthly'
    else if (freq === 'WEEKLY') type = interval === '2' ? 'biweekly' : 'weekly'
    else return null
    // Only INTERVAL=2 (weekly→biweekly) is representable; any other non-1 interval is out.
    if (
        interval &&
        interval !== '1' &&
        !(freq === 'WEEKLY' && interval === '2')
    )
        return null

    const rec: Recurrence = { type, startDate, seriesId }
    // A monthly series falls on its start's day of the month: BYMONTHDAY may only say the same.
    const monthDay = fields.get('BYMONTHDAY')
    if (monthDay && !(type === 'monthly' && Number(monthDay) === Number(startDate.slice(8, 10))))
        return null
    const byday = fields.get('BYDAY')
    if (byday) {
        if (type === 'monthly') return null // "the second Tuesday" has no form here
        const days = byday.split(',').map(c => DAY_CODES.indexOf(c))
        if (days.some(i => i < 0)) return null
        rec.daysOfWeek = days.sort((a, b) => a - b)
        if (type === 'daily') rec.type = 'weekly' // every day, but only on these weekdays
        // RRULE counts fortnights in weeks that begin on WKST, the model in 7-day blocks from the
        // start: the dates agree only when no listed day comes before the start in its WKST week.
        if (type === 'biweekly') {
            const wkst = DAY_CODES.indexOf(fields.get('WKST') ?? 'MO')
            if (wkst < 0) return null
            const into = (day: number) => (day - wkst + 7) % 7
            if (days.some(d => into(d) < into(weekdayOf(startDate)))) return null
        }
    }
    const until = fields.get('UNTIL')
    if (until) {
        const end = untilDate(until, timeZone, startDateTime)
        if (!end) return null // an end we cannot read must not become "never ends"
        rec.endDate = end
    }
    return rec
}

/**
 * The first VALID occurrence date (YYYY-MM-DD) of a recurrence — the earliest day on/after
 * `startDate` whose weekday is in `daysOfWeek`. Guards against malformed data where `startDate`
 * lands on an off-day: Google always treats DTSTART as an occurrence, so an off-day start would
 * spuriously appear on the wrong weekday. (daily/monthly have no weekday set → startDate as-is.)
 */
export function firstOccurrence(rec: Recurrence): string {
    if (
        (rec.type === 'weekly' || rec.type === 'biweekly') &&
        rec.daysOfWeek &&
        rec.daysOfWeek.length
    ) {
        let t = Date.parse(`${rec.startDate}T00:00:00Z`)
        if (!Number.isNaN(t)) {
            for (let i = 0; i < 7; i++) {
                const d = new Date(t)
                if (rec.daysOfWeek.includes(d.getUTCDay()))
                    return d.toISOString().slice(0, 10)
                t += 86_400_000
            }
        }
    }
    return rec.startDate
}

/** The recurrence a `recurrenceSignature` was made from, without its seriesId. Undefined for none. */
export function recurrenceOfSignature(signature: string): Recurrence | undefined {
    if (!signature) return undefined
    const [type, daysOfWeek, startDate, endDate] = JSON.parse(signature) as [RecurrenceType, number[] | null, string, string | null]
    return { type, startDate, seriesId: '', daysOfWeek: daysOfWeek ?? undefined, endDate: endDate ?? undefined }
}

/** The synced part of a recurrence (excludes seriesId) for change-detection signatures. */
export function recurrenceSignature(
    rec: Recurrence | undefined,
): string {
    if (!rec) return ''
    return JSON.stringify([
        rec.type,
        rec.daysOfWeek ? [...rec.daysOfWeek].sort((a, b) => a - b) : null,
        rec.startDate,
        rec.endDate ?? null,
    ])
}
