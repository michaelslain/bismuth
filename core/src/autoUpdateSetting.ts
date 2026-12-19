// core/src/autoUpdateSetting.ts
// Whether this copy applies an available update by itself. `update.autoUpdate` in `.settings`
// decides when it is written; left out, a downloaded copy (a release build) updates by itself and a
// build from source does not, since its update pulls and rebuilds the developer's own clone.
// Pure: GET /update/status reads the file and the build kind and asks here.

/** Seconds of notice the banner gives, with a cancel, before an automatic update relaunches. */
export const AUTO_UPDATE_NOTICE_SECONDS = 10

/** The longest notice an apply request may ask for. */
export const MAX_NOTICE_SECONDS = 60

/** `settings` is the parsed `.settings` (anything); `release` is whether this is a release build. */
export function autoUpdateOn(settings: unknown, release: boolean): boolean {
    const update =
        settings && typeof settings === 'object'
            ? (settings as Record<string, unknown>).update
            : undefined
    const stored =
        update && typeof update === 'object'
            ? (update as Record<string, unknown>).autoUpdate
            : undefined
    return typeof stored === 'boolean' ? stored : release
}

/** An apply request's `notice`: whole seconds in 0..MAX_NOTICE_SECONDS, anything else 0. */
export function noticeSeconds(v: unknown): number {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0
    return Math.min(Math.floor(v), MAX_NOTICE_SECONDS)
}
