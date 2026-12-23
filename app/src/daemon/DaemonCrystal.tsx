// app/src/daemon/DaemonCrystal.tsx
// The daemon's mark: a bismuth crystal seen from above, in the wordmark's rainbow sheen. It shows
// what the daemon is doing (off, ready, working, replying, pages to review, failed) and is a tool's
// indicator, never a character: no face, no reaction to the pointer. At rest only its colours move,
// and inside a line of text not even those.
// What to draw at any moment is daemonCrystalModel.ts's job; this component owns the clocks.
//
// `props.mood` is the RAW derived mood, which the caller is free to flip on every poll or keystroke:
// this component runs the settle (`settleMood`), so what paints changes only after the new mood has
// held MOOD_SETTLE_MS.
//
// The step clock stops while the document is hidden, on cleanup and under `prefers-reduced-motion:
// reduce` (the crystal stays at its first step), and follows the app's `--motion-scale`.
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js'
import Sheen from '../ui/Sheen'
import {
    crystalLines,
    initialSettle,
    moodLabel,
    motionTickMs,
    MOOD_SETTLE_MS,
    settleMood,
    type DaemonMood,
    type SettleState,
} from './daemonCrystalModel'
import styles from './DaemonCrystal.module.css'

/** Whole pixels, so every 1px line lands on the pixel grid. */
const PX = { hero: 112, compact: 22, avatar: 16, peek: 16, inline: 14 } as const

export type DaemonCrystalProps = {
    mood: DaemonMood
    /** `hero` (default): the intro's art. `compact`: the head of the menu bar panel. `avatar`: beside
     *  a name on a chat reply. `inline`: inside a line of UI text. `peek`: on the chat composer's
     *  edge, one per running subagent. */
    size?: keyof typeof PX
    /** Whose mark it is, for its accessible name. Default `daemon`. */
    label?: string
    /** True while the host has no snapshot yet: the first mood is provisional, so the first real one
     *  shows at once when this drops, with no settle delay. */
    loading?: boolean
    class?: string
}

const FLAT: DaemonMood[] = ['asleep', 'alert', 'hurt']

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

function isHidden(): boolean {
    return (
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
    )
}

/** The app's `--motion-scale` (global.css), read off the root — 0 means motion is off. */
function motionScale(): number {
    if (typeof document === 'undefined') return 1
    const raw = getComputedStyle(document.documentElement)
        .getPropertyValue('--motion-scale')
        .trim()
    return raw === '' ? 1 : parseFloat(raw)
}

function reducedMotionQuery(): MediaQueryList | undefined {
    return typeof window !== 'undefined'
        ? window.matchMedia?.(REDUCED_MOTION)
        : undefined
}

const DaemonCrystal: Component<DaemonCrystalProps> = props => {
    const [tick, setTick] = createSignal(0)
    const [hidden, setHidden] = createSignal(isHidden())
    const [scale, setScale] = createSignal(motionScale())
    const [reduced, setReduced] = createSignal(
        reducedMotionQuery()?.matches ?? false,
    )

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

    onMount(() => {
        const onVisibility = () => setHidden(isHidden())
        document.addEventListener('visibilitychange', onVisibility)
        const mq = reducedMotionQuery()
        const onMotion = (e: MediaQueryListEvent) => setReduced(e.matches)
        mq?.addEventListener('change', onMotion)
        // `--motion-scale` is written onto the root's inline style by settingsCssVars, so the
        // setting changing is a root `style` mutation — watch it so a crystal whose state is
        // not changing still re-clocks on the new scale. `class` covers a theme swap.
        const motionObserver = new MutationObserver(() =>
            setScale(motionScale()),
        )
        motionObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['style', 'class'],
        })
        onCleanup(() => {
            motionObserver.disconnect()
            document.removeEventListener('visibilitychange', onVisibility)
            mq?.removeEventListener('change', onMotion)
        })
    })

    // The step clock. Restarts from tick 0 whenever the shown mood changes, the page comes back into
    // view, reduced motion flips, or `--motion-scale` changes.
    createEffect(() => {
        const ms = motionTickMs(mood(), scale())
        setTick(0)
        if (hidden() || reduced() || ms === null) return
        const id = setInterval(() => setTick(t => t + 1), ms)
        onCleanup(() => clearInterval(id))
    })

    const px = () => PX[props.size ?? 'hero']
    const lines = createMemo(() => crystalLines(mood(), px(), tick()))

    return (
        <div
            class={`${styles.crystal} ${props.class ?? ''}`}
            style={{ width: `${px()}px`, height: `${px()}px` }}
            role="img"
            aria-label={`${props.label ?? 'daemon'}: ${moodLabel(mood())}`}
            data-mood={mood()}
            data-size={props.size ?? 'hero'}
            data-testid="daemon-crystal"
        >
            {/* Off, to review and failed leave the rainbow for one ink of their own. */}
            <Show
                when={FLAT.includes(mood())}
                fallback={<Sheen lines={lines()} />}
            >
                <svg class={styles.flat} width={px()} height={px()} aria-hidden="true">
                    <For each={lines()}>{l => <path classList={{ [styles.solid]: l.solid }} d={l.d} />}</For>
                </svg>
            </Show>
        </div>
    )
}

export default DaemonCrystal
