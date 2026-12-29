import { createMemo, createSignal, For, onCleanup, Show, untrack, type Component } from 'solid-js'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import { displayWidth } from '../editor/tableModel'
import { cutLine } from './cutLine'
import { clip, nameNotes, type MapNode } from './nestedMap'
import type { MapScreen } from './mapScreen'
import styles from './MapNotes.module.css'

export type MapNotesProps = { node: MapNode; screen: MapScreen }

const NAME_MAX = 32
/** The most notes drawn at once: the best linked of those in view. More come out as the camera nears. */
const MOST = 300

/** The notes of a group, each with its character on the graph, joined by their links. The best linked
 *  are named first; more names join as there is room. */
const MapNotes: Component<MapNotesProps> = props => {
    const [over, setOver] = createSignal<number | null>(null)
    const labels = createMemo(() => props.node.notes.map(n => clip(n.node.label, NAME_MAX)))
    const spots = createMemo(() => props.node.notes.map(n => props.screen.at({ x: n.x, y: n.y, w: 0, h: 0 })))
    const isLit = (i: number) => props.screen.lit()?.has(props.node.notes[i]!.node.id) ?? false
    const seen = createMemo(() => {
        const pane = props.screen.pane()
        const inView = spots().map(s => s.x > -240 && s.y > -20 && s.x < pane.w + 240 && s.y < pane.h + 20)
        // One being looked for is always drawn.
        let left = MOST - inView.filter((on, i) => on && isLit(i)).length
        return inView.map((on, i) => on && (isLit(i) || left-- > 0))
    })
    /** Both ends drawn, or one of them off the pane: a line never ends in a note that is not there. */
    const drawn = (a: number, b: number) => (seen()[a] && (seen()[b] || !near(b))) || (seen()[b] && !near(a))
    const near = (i: number) => {
        const pane = props.screen.pane()
        const s = spots()[i]!
        return s.x > 0 && s.y > 0 && s.x < pane.w && s.y < pane.h
    }
    const box = createMemo(() => props.screen.at(props.node.rect))
    const named = createMemo(() => {
        const some = spots().flatMap((s, i) => (seen()[i] ? [{ ...s, label: labels()[i]!, i }] : []))
        const sides = nameNotes(some, props.screen.cell(), box())
        return new Map(some.map((d, k) => [d.i, sides[k]!]))
    })
    const joined = createMemo(() => {
        const on = over()
        if (on === null) return null
        return new Set([on, ...props.node.noteLinks.flatMap(l => (l.a === on ? [l.b] : l.b === on ? [l.a] : []))])
    })
    const nameShown = (i: number) => !!named().get(i) || !!joined()?.has(i) || isLit(i)
    /** Where the names are: no line runs through one. */
    const names = createMemo(() => {
        const cell = props.screen.cell()
        return spots().flatMap((s, i) => {
            if (!seen()[i] || !nameShown(i)) return []
            const w = displayWidth(labels()[i]!) * cell.w
            return [{ x: named().get(i) === 'left' ? s.x - cell.w * 1.5 - w : s.x + cell.w * 1.5, y: s.y - cell.h * 0.4, w, h: cell.h * 0.8 }]
        })
    })
    /** A line meets the character where its ink is: a `.` stands low on its row. */
    const foot = (i: number) => spots()[i]!.y + (props.screen.glyph(props.node.notes[i]!.node.id) === '.' ? 4 : 1)
    let gone = false
    const hover = (i: number | null) => {
        // A button taken away while focused still says it was left.
        if (gone) return
        setOver(i)
        props.screen.onHoverNote(i === null ? null : props.node.notes[i]!.node.id, props.node)
    }
    // Gone from under the pointer, it hears of no leave.
    onCleanup(() => {
        gone = true
        if (untrack(over) !== null) props.screen.onHover(null)
    })
    return (
        <>
            <svg class={styles.links} aria-hidden="true">
                <For each={props.node.noteLinks}>
                    {l => (
                        <Show when={drawn(l.a, l.b)}>
                            <path
                                classList={{ [styles.on!]: over() === l.a || over() === l.b }}
                                d={cutLine({ x: spots()[l.a]!.x, y: foot(l.a) }, { x: spots()[l.b]!.x, y: foot(l.b) }, names())}
                            />
                        </Show>
                    )}
                </For>
            </svg>
            <For each={props.node.notes}>
                {(n, i) => (
                    <Show when={seen()[i()]}>
                        <PlainButton
                            class={styles.note}
                            classList={{ [styles.dim!]: !!joined() && !joined()!.has(i()), [styles.lit!]: isLit(i()) }}
                            style={{ transform: `translate(${spots()[i()]!.x}px, ${spots()[i()]!.y}px)` }}
                            aria-label={`Open ${n.node.label}`}
                            data-testid="map-note"
                            onClick={() => props.screen.onNote(n.node.id)}
                            onPointerEnter={() => hover(i())}
                            onPointerLeave={() => hover(null)}
                            onFocus={() => hover(i())}
                            onBlur={() => hover(null)}
                        >
                            <Text as="span" inherit style={{ color: props.screen.colorOf(props.node) }}>
                                {props.screen.glyph(n.node.id)}
                            </Text>
                            <Show when={nameShown(i())}>
                                <Text as="span" size="inherit" class={`${styles.name} ${named().get(i()) === 'left' ? styles.left : ''}`}>
                                    {labels()[i()]}
                                </Text>
                            </Show>
                        </PlainButton>
                    </Show>
                )}
            </For>
        </>
    )
}

export default MapNotes
