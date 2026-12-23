// app/src/daemon/daemonCrystalModel.ts
// The pure model behind <DaemonCrystal> and the menu bar icon (named daemonCrystalModel because on
// a case-insensitive filesystem './daemonCrystal' and './DaemonCrystal' are the same path). It
// decides which state the daemon is in and which lines the crystal draws at a given moment.
//
// The mark is a bismuth crystal seen from above: square terraces stepping down into a pit that sits
// off centre. It is a tool's indicator, so it has no eyes and no other human feature, its lines hold
// still at rest, and it does not react to the pointer. State is told by which terraces are drawn and
// filled and by a broken corner, so it reads without colour too.

export type DaemonMood =
    | 'asleep' // daemon disabled or not running
    | 'idle'
    | 'busy' // a cron running or an inbox page mid-run
    | 'alert' // inbox has pages needing review
    | 'hurt' // a cron failed in the last 30 minutes
    | 'listening' // the user is typing in the daemon chat
    | 'thinking' // the daemon chat is busy but no reply text has streamed yet
    | 'talking' // the daemon chat is streaming a reply

export type MoodInput = {
    enabled: boolean
    running: boolean
    cronsRunning: number
    recentFailure: boolean
    inboxDue: number
    inboxWorking: boolean
    chatBusy: boolean
    composing: boolean
    /** Text is actively streaming into the reply. Absent (or false) while a reply is pending —
     *  that reads as `thinking`, not `talking`. */
    chatSpeaking?: boolean
}

/** First match wins. */
export function deriveMood(i: MoodInput): DaemonMood {
    if (!i.enabled || !i.running) return 'asleep'
    if (i.chatBusy) return i.chatSpeaking ? 'talking' : 'thinking'
    if (i.composing) return 'listening'
    if (i.recentFailure) return 'hurt'
    if (i.cronsRunning > 0 || i.inboxWorking) return 'busy'
    if (i.inboxDue > 0) return 'alert'
    return 'idle'
}

/** An unlit terrace. */
const DIM = 0.35

/** One terrace: an outline in the crystal's own px and the square it lies in, `solid` when it is
 *  filled (up to the next terrace, where `d` holds that one too), `alpha` its light. */
export type CrystalLine = {
    d: string
    x: number
    y: number
    size: number
    alpha: number
    solid: boolean
}

/** Terrace count and the step to the next one, on the far (left) and near (top) sides. A larger
 *  crystal gets more terraces, never thicker lines. */
function terraces(px: number): { count: number; far: number; near: number } {
    if (px >= 60) return { count: 8, far: 9, near: 4 }
    return { count: px >= 20 ? 4 : 3, far: 3, near: 2 }
}

/** How brightly terrace `i` (0 is the outermost) is lit. */
function light(mood: DaemonMood, i: number, count: number, tick: number): number {
    switch (mood) {
        // One terrace at a time, stepping outward. It starts one step out of the pit, so with motion off
        // working never looks like replying, which starts in the pit.
        case 'busy':
        case 'thinking':
            return i === count - 1 - ((tick + 1) % count) ? 1 : DIM
        case 'talking': // growing outward from the pit
            return i >= count - 1 - (tick % count) ? 1 : DIM
        default:
            return 1
    }
}

/** Which terraces fill in: the lit ones while it works or replies, all but the outermost when pages
 *  wait. A filled band is what tells the states apart at the size of a line of text. */
function isSolid(mood: DaemonMood, i: number, alpha: number): boolean {
    if (mood === 'alert') return i > 0
    return (mood === 'busy' || mood === 'thinking' || mood === 'talking') && alpha === 1
}

/** The crystal at `px` square, as 1px lines centred on half pixels so they land crisp. */
export function crystalLines(mood: DaemonMood, px: number, tick: number): CrystalLine[] {
    const { count, far, near } = terraces(px)
    const t = Math.max(0, Math.floor(tick))
    const square = (i: number) => {
        const x = 0.5 + i * far
        const y = 0.5 + i * near
        const w = px - 1 - i * (far + near)
        return { x, y, w, d: `M${x} ${y}H${x + w}V${y + w}H${x}Z` }
    }
    // A failed crystal has lost its top right corner, each terrace less of it than the one outside.
    const broken = mood === 'hurt' ? Math.round(px * 0.42) : 0
    const lines = Array.from({ length: count }, (_, i) => {
        const { x, y, w, d } = square(i)
        const alpha = light(mood, i, count, t)
        const solid = isSolid(mood, i, alpha)
        const cut = Math.max(0, broken - i * (far + near))
        return {
            d: cut
                ? `M${x + w - cut} ${y}H${x}V${y + w}H${x + w}V${y + cut}`
                : solid && i < count - 1
                  ? d + square(i + 1).d
                  : d,
            x: i * far,
            y: i * near,
            size: w + 1,
            alpha,
            solid,
        }
    })
    // Switched off, the crystal is emptier: every other terrace.
    return mood === 'asleep' ? lines.filter((_, i) => i % 2 === 0) : lines
}

/** The step clock of the states that move. Every value is >= 600ms: anything faster read as
 *  flicker. The other states hold still. */
const TICK_MS: Partial<Record<DaemonMood, number>> = {
    busy: 700,
    thinking: 900,
    talking: 640,
}

/** The step clock under the app's `--motion-scale` (global.css: it multiplies every duration, and 0
 *  turns motion off). `null` = nothing moves. A scale above 1 slows the clock like every other
 *  duration; one below 1 never speeds it past the state's own clock. A non-finite scale (var unset)
 *  counts as 1. */
export function motionTickMs(mood: DaemonMood, scale: number): number | null {
    const ms = TICK_MS[mood]
    const s = Number.isFinite(scale) ? scale : 1
    if (ms === undefined || s <= 0) return null
    return ms * Math.max(1, s)
}

/** What a state is called where a person reads it. */
const LABEL: Record<DaemonMood, string> = {
    asleep: 'off',
    idle: 'ready',
    listening: 'ready',
    busy: 'working',
    thinking: 'working',
    talking: 'replying',
    alert: 'to review',
    hurt: 'failed',
}

export function moodLabel(mood: DaemonMood): string {
    return LABEL[mood]
}

// ── Mood settle ──────────────────────────────────────────────────────────────────────────────
// The raw derived mood can flip several times a second (a poll, a keystroke). The crystal should
// only ever show a mood that has HELD for MOOD_SETTLE_MS — this is the hysteresis. Pure: the
// component supplies `nowMs` (wall clock) on every prop change and on a timer for the pending
// deadline, never a sleep.

/** How long a new mood must hold before the crystal shows it. */
export const MOOD_SETTLE_MS = 1500

export type SettleState = {
    /** The mood currently painted. */
    shown: DaemonMood
    /** A candidate mood waiting to hold long enough to become `shown`; null when nothing is pending. */
    pending: DaemonMood | null
    /** When `pending` started being considered (ms, same clock as `nowMs`). */
    since: number
}

/** Shows the first mood immediately — there is nothing to settle against yet. */
export function initialSettle(mood: DaemonMood, nowMs: number): SettleState {
    return { shown: mood, pending: null, since: nowMs }
}

/** Feed the latest raw mood + the current time in. `pending` restarts every time `next` changes to
 *  something new; `shown` only flips to `pending` once it has held `MOOD_SETTLE_MS` without
 *  changing; `next === shown` just clears any stale pending. */
export function settleMood(
    s: SettleState,
    next: DaemonMood,
    nowMs: number,
): SettleState {
    if (next === s.shown)
        return s.pending === null
            ? s
            : { shown: s.shown, pending: null, since: s.since }
    if (next !== s.pending) return { shown: s.shown, pending: next, since: nowMs }
    if (nowMs - s.since >= MOOD_SETTLE_MS)
        return { shown: next, pending: null, since: nowMs }
    return s
}
