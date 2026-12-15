// app/src/daemon/cronFrequency.ts
// Converts a 5-part cron expression to the short frequency a crons list row shows, e.g.
// "*/5 * * * *" → "every 5m", "0 18 * * 0" → "sundays at 18:00", in the words the cron templates'
// `when` uses. Pure, no Solid imports — see cronFrequency.test.ts.

const DAYS = ['sundays', 'mondays', 'tuesdays', 'wednesdays', 'thursdays', 'fridays', 'saturdays']
const SHORT_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

const plain = (part: string) => /^\d+$/.test(part)

/** "18:00" when minute and hour are single numbers, else null. */
function clock(min: string, hour: string): string | null {
    if (!plain(min) || !plain(hour)) return null
    return `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`
}

/** "sundays", "weekdays", "mon, wed": the days a day-of-week field names, or null. */
function days(dow: string): string | null {
    if (dow === '1-5') return 'weekdays'
    if (dow === '0,6' || dow === '6,0') return 'weekends'
    // The daemon's Sunday is 0 only: a 7 never matches, so it names no day here either.
    const list = dow.split(',')
    if (!list.every(d => plain(d) && Number(d) <= 6)) return null
    const nums = list.map(Number)
    if (nums.length === 1) return DAYS[nums[0]] ?? null
    return nums.map(d => SHORT_DAYS[d]).join(', ')
}

function ordinal(n: number): string {
    const tens = n % 100
    if (tens >= 11 && tens <= 13) return `${n}th`
    return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

// A day named with a clock time only: a bare `mondays` would hide that it fires many times that day.
const at = (words: string, time: string | null) => (time ? `${words} at ${time}` : words)
export default function cronFrequency(expr: string): string {
    if (!expr) return ''
    const parts = expr.trim().split(/\s+/)
    if (parts.length < 5) return expr
    const [min, hour, dom, month, dow] = parts
    // A schedule held to some months is shown as written: no word below says which months.
    if (month !== '*') return expr

    // Every N minutes: */N * * * *
    if (min.startsWith('*/') && hour === '*' && dom === '*' && dow === '*') {
        const n = parseInt(min.slice(2))
        return n === 1 ? 'every min' : `every ${n}m`
    }
    // Every minute: * * * * *
    if (min === '*' && hour === '*' && dom === '*' && dow === '*')
        return 'every min'
    // Every N hours: 0 */N * * *
    if (min === '0' && hour.startsWith('*/') && dom === '*' && dow === '*') {
        const n = parseInt(hour.slice(2))
        return n === 1 ? 'hourly' : `every ${n}h`
    }
    // Hourly: 0 * * * *
    if (min === '0' && hour === '*' && dom === '*' && dow === '*')
        return 'hourly'
    // Every N days: M H */N * *
    if (dom.startsWith('*/') && dow === '*') {
        const n = parseInt(dom.slice(2))
        return at(n === 1 ? 'daily' : `every ${n}d`, clock(min, hour))
    }
    // Daily: 0 H * * *  or  H H * * *
    if (
        dom === '*' &&
        dow === '*' &&
        !hour.includes('*') &&
        !hour.includes('/') &&
        !min.includes('*') &&
        !min.includes('/')
    )
        return at('daily', clock(min, hour))
    // Weekly: specific day of week
    if (dow !== '*' && !dow.includes('*') && !dow.includes('/')) {
        const named = days(dow)
        const time = clock(min, hour)
        return named && time && dom === '*' ? at(named, time) : 'weekly'
    }
    // Monthly: specific day of month
    if (dom !== '*' && !dom.includes('*') && !dom.includes('/') && dow === '*') {
        const time = clock(min, hour)
        return plain(dom) && time ? at(`the ${ordinal(Number(dom))}`, time) : 'monthly'
    }
    return expr
}
