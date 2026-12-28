// app/src/daemon/logDetail.ts
// Pure helpers behind an expanded daemon log row: a stable key per event (so an expanded row
// survives the 5s re-poll that replaces every event object), the long timestamp and meta line the
// detail shows, and the vault path of the day file the event lives in. No framework imports.
import type { ActivityEvent } from '../../../core/src/daemonActivity'

/** Identity for one event across polls — the poll hands back fresh objects every time. */
export function eventKey(e: ActivityEvent): string {
    return `${e.ts}|${e.kind}|${e.name}|${e.event}|${e.outcome ?? ''}`
}

/** "Oct 12, 20:11:24" — the second-precision time the one-line row rounds away. */
export function fullTime(ts: string): string {
    const d = new Date(ts)
    const p = (n: number) => String(n).padStart(2, '0')
    const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    return `${day}, ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** "<1s" | "1.4s" | "3m 12s" — the exact duration the row's bucket hides; null without one. */
export function fullDuration(ms: number | undefined): string | null {
    if (ms === undefined) return null
    if (ms < 1000) return `${ms}ms`
    // Both forms split the ROUNDED value, so no part reaches 60.
    const tenths = (ms / 1000).toFixed(1)
    if (Number(tenths) < 60) return `${tenths}s`
    const total = Math.round(ms / 1000)
    const m = Math.floor(total / 60)
    const s = total % 60
    return s === 0 ? `${m}m` : `${m}m ${s}s`
}

/** The expanded row's meta line: time // kind // duration // cause, empty parts dropped. */
export function detailMeta(e: ActivityEvent): string {
    const parts = [fullTime(e.ts), e.kind, fullDuration(e.durationMs)]
    if (e.cause) parts.push(`cause ${e.cause}`)
    return parts.filter(Boolean).join(' // ')
}

/** The vault-relative path of the log file holding `e` — `.daemon/logs/activity-YYYY-MM-DD.jsonl`
 *  — or null for an event read without one. */
export function logPath(e: ActivityEvent): string | null {
    return e.file ? `.daemon/logs/${e.file}` : null
}
