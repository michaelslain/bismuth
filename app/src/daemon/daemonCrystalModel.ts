// app/src/daemon/daemonCrystalModel.ts
// The pure model behind <DaemonCrystal> and the menu bar icon (named daemonCrystalModel because on
// a case-insensitive filesystem './daemonCrystal' and './DaemonCrystal' are the same path). It
// decides which state the daemon is in and which lines the crystal draws.
//
// The mark is a bismuth crystal seen from above: square terraces stepping down into a pit that sits
// off centre. It is a tool's indicator, so it has no eyes and no other human feature, its lines hold
// still at rest, and it does not react to the pointer. Inside the app its colours tell the state
// (crystalColoring.ts holds them); in the menu bar, which has one ink, its shape does.

import { crystalHues, type CrystalHue } from './crystalColoring'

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

/** One terrace: a whole square in the crystal's own px, `solid` when it is filled, `hue` its colour, or
 *  null in a state drawn in one ink. `ahead` is how many steps into the loop of a working crystal it starts,
 *  or null when it holds still (DaemonCrystal.module.css). */
export type CrystalLine = {
    d: string
    solid: boolean
    hue: CrystalHue | null
    ahead: number | null
}

/** One terrace of the menu bar icon, which has one ink for every state: `alpha` is how strong it is drawn. */
export type BarLine = {
    d: string
    solid: boolean
    alpha: number
}

/** How far each terrace steps in, on the far (left) and near (top) sides. */
const FAR = 3
const NEAR = 2

/** The px the crystal is drawn on when it is shown at `px`. A large one is the 22 px drawing scaled up,
 *  lines and all, so a line keeps its share of the crystal at every size, as in the dock icon. */
export function crystalGrid(px: number): number {
    return px > 22 ? 22 : px
}

/** True for the states that wear the working colouring (crystalColoring.ts). */
export function worksMood(mood: DaemonMood): boolean {
    return mood === 'busy' || mood === 'thinking' || mood === 'talking'
}

/** The states drawn in one ink of their own in place of the crystal's colours. */
const ONE_INK: DaemonMood[] = ['asleep', 'alert', 'hurt']

/** The terraces on a grid of `px`, outermost first, as squares whose 1px lines land crisp. */
function squares(px: number): { x: number; y: number; w: number; d: string }[] {
    return Array.from({ length: px >= 20 ? 4 : 3 }, (_, i) => {
        const x = 0.5 + i * FAR
        const y = 0.5 + i * NEAR
        const w = px - 1 - i * (FAR + NEAR)
        return { x, y, w, d: `M${x} ${y}H${x + w}V${y + w}H${x}Z` }
    })
}

/** Switched off, the crystal is emptier: every other terrace. */
const whenOff = <T>(mood: DaemonMood, lines: T[]): T[] => (mood === 'asleep' ? lines.filter((_, i) => i % 2 === 0) : lines)

/** The crystal in colour on a grid of `px` (`crystalGrid`). While the daemon works each colour moves out
 *  a terrace a step and starts over in the pit, gold first; they hold still in a reply, which moves by itself; pages to review fill all but the rim. */
export function crystalLines(mood: DaemonMood, px: number): CrystalLine[] {
    const all = squares(px)
    const hues = ONE_INK.includes(mood) ? null : crystalHues(worksMood(mood), all.length)
    const moves = mood === 'busy' || mood === 'thinking'
    const lines = all.map(({ d }, i): CrystalLine => ({
        d,
        solid: mood === 'alert' && i > 0,
        hue: hues?.[i] ?? null,
        ahead: moves ? i + 1 : null,
    }))
    return whenOff(mood, lines)
}

/** A terrace that is not filled while the daemon works: in one ink the filled one needs the others back. */
const DIM = 0.35

/** The crystal for the menu bar, where shape alone tells the states apart: working fills the terrace
 *  around the pit, a failure breaks the top right corner away. */
export function barLines(mood: DaemonMood, px: number): BarLine[] {
    const all = squares(px)
    const works = worksMood(mood)
    const lit = all.length - 2
    // Each terrace loses less of its corner than the one outside.
    const broken = mood === 'hurt' ? Math.round(px * 0.42) : 0
    const lines = all.map(({ x, y, w, d }, i) => {
        const cut = Math.max(0, broken - i * (FAR + NEAR))
        const fills = works && i === lit
        return {
            // A filled band stops at the next terrace.
            d: cut ? `M${x + w - cut} ${y}H${x}V${y + w}H${x + w}V${y + cut}` : fills ? d + all[i + 1].d : d,
            solid: fills || (mood === 'alert' && i > 0),
            alpha: works && !fills ? DIM : 1,
        }
    })
    return whenOff(mood, lines)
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
