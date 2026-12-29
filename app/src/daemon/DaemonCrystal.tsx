// app/src/daemon/DaemonCrystal.tsx
// The daemon's mark: a bismuth crystal seen from above. It shows what the daemon is doing (off, ready,
// working, replying, pages to review, failed) and is a tool's indicator, never a character: no face,
// no reaction to the pointer. Ready and working wear the two colourings of the logo
// (crystalColoring.ts), and only a working crystal moves: its colours step
// outward from the middle, over and over (DaemonCrystal.module.css). Every square stays whole.
// What to draw is daemonCrystalModel.ts's job.
//
// `props.mood` is the RAW derived mood, which the caller is free to flip on every poll or keystroke:
// this component runs the settle (`settleMood`), so what paints changes only after the new mood has
// held MOOD_SETTLE_MS.
import { createEffect, createMemo, createSignal, Index, onCleanup, type Component } from 'solid-js'
import {
    crystalGrid,
    crystalLines,
    initialSettle,
    moodLabel,
    MOOD_SETTLE_MS,
    settleMood,
    type DaemonMood,
    type SettleState,
} from './daemonCrystalModel'
import styles from './DaemonCrystal.module.css'

/** Whole pixels, and whole multiples of the drawing's grid, so every line lands on the pixel grid. */
const PX = { hero: 110, compact: 22, avatar: 16, inline: 14 } as const

export type DaemonCrystalProps = {
    mood: DaemonMood
    /** `hero` (default): the intro's art. `compact`: the head of the menu bar panel. `avatar`: beside
     *  a name on a chat reply, and over the composer while subagents run. `inline`: inside a line of UI text. */
    size?: keyof typeof PX
    /** Whose mark it is, for its accessible name. Default `daemon`. */
    label?: string
    /** True while the mood is provisional, because the host is still reading it: the first real one
     *  shows at once when this drops, with no settle delay. */
    loading?: boolean
    class?: string
}

const DaemonCrystal: Component<DaemonCrystalProps> = props => {
    // `props.mood` is the RAW derived mood — it can flip several times a second (a poll, a
    // keystroke). `settle` holds it to `MOOD_SETTLE_MS` before it counts as a real mood change
    // (daemonCrystalModel.ts's hysteresis).
    const [settle, setSettle] = createSignal<SettleState>(
        initialSettle(props.mood, Date.now()),
    )

    // Feed every raw mood change into the settle machine — except while `loading`: the mood
    // derived from a not-yet-loaded snapshot is provisional, so it must not itself settle or
    // paint. The moment `loading` drops, the first real mood shows immediately rather than waiting out MOOD_SETTLE_MS like an ordinary change.
    createEffect((wasLoading: boolean) => {
        const loading = props.loading ?? false
        const next = props.mood
        if (loading) return true
        if (wasLoading) {
            setSettle(initialSettle(next, Date.now()))
            return false
        }
        setSettle(s => settleMood(s, next, Date.now()))
        return false
    }, props.loading ?? false)

    // A settle can only flip once its `pending` has held MOOD_SETTLE_MS — that needs a clock of
    // its own, not just a reaction to prop changes, in case the mood stops changing while waiting.
    createEffect(() => {
        const s = settle()
        if (s.pending === null) return
        const remaining = s.since + MOOD_SETTLE_MS - Date.now()
        const id = setTimeout(
            () =>
                setSettle(cur =>
                    settleMood(
                        cur,
                        props.mood,
                        Math.max(Date.now(), cur.since + MOOD_SETTLE_MS),
                    ),
                ),
            Math.max(0, remaining),
        )
        onCleanup(() => clearTimeout(id))
    })

    const mood = createMemo(() => settle().shown)

    const px = () => PX[props.size ?? 'hero']
    const grid = () => crystalGrid(px())
    const lines = createMemo(() => crystalLines(mood(), grid()))

    return (
        <div
            class={`${styles.crystal} ${props.class ?? ''}`}
            style={{ width: `${px()}px`, height: `${px()}px` }}
            role="img"
            aria-label={`${props.label ?? 'daemon'}: ${moodLabel(mood())}`}
            data-mood={mood()}
            data-size={props.size ?? 'hero'}
            data-squares={lines().length}
            data-testid="daemon-crystal"
        >
            <svg class={styles.lines} viewBox={`0 0 ${grid()} ${grid()}`} width={px()} height={px()} aria-hidden="true">
                {/* By index, so a new state repaints the squares and never replaces them under a pointer. */}
                <Index each={lines()}>
                    {l => (
                        <path
                            classList={{ [styles.solid]: l().solid, [styles.moves]: l().ahead !== null }}
                            d={l().d}
                            style={{
                                color: l().hue ? `var(--${l().hue})` : undefined,
                                '--ahead': l().ahead ?? undefined,
                            }}
                        />
                    )}
                </Index>
            </svg>
        </div>
    )
}

export default DaemonCrystal
