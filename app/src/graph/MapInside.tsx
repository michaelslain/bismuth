import { createMemo, For, Show, type Component } from 'solid-js'
import MapBox from './MapBox'
import MapNotes from './MapNotes'
import { cutLine } from './cutLine'
import type { MapNode } from './nestedMap'
import type { MapScreen } from './mapScreen'
import styles from './MapInside.module.css'

export type MapInsideProps = { node: MapNode; screen: MapScreen }

/** Lines drawn at rest: the strongest few for each box. The rest show for the box under the pointer. */
const LINKS_PER_BOX = 1.6

/** What an open box holds: its smaller boxes joined where their notes link, or its notes. */
const MapInside: Component<MapInsideProps> = props => {
    const byKey = createMemo(() => new Map(props.node.children.map(c => [c.group!.key, c])))
    /** The box in here that is under the pointer. */
    const focus = createMemo(() => {
        const on = props.screen.hovered()
        // In a box that fills the pane the pointer is always over it, and picks nothing out.
        return on?.parent === props.node && props.screen.at(on.rect).w < props.screen.pane().w * 0.4 ? on.group!.key : null
    })
    const near = createMemo(() => {
        const on = focus()
        if (!on) return null
        const keys = new Set([on])
        for (const l of props.node.links) if (l.a === on || l.b === on) (keys.add(l.a), keys.add(l.b))
        return keys
    })
    const holding = createMemo(() => {
        const lit = props.screen.lit()
        return new Set(lit?.size ? props.node.children.filter(c => c.group!.nodes.some(n => lit.has(n.id))).map(c => c.group!.key) : [])
    })
    const stateOf = (key: string): 'lit' | 'dim' | undefined => {
        const on = holding()
        if (on.size) return on.has(key) ? 'lit' : 'dim'
        const n = near()
        return !n || n.has(key) ? undefined : 'dim'
    }
    const lines = createMemo(() => {
        const on = focus()
        const all = props.node.links
        const most = all[0]?.count ?? 1
        const some = on ? all.filter(l => l.a === on || l.b === on) : all.slice(0, Math.max(5, Math.round(byKey().size * LINKS_PER_BOX)))
        return some.map(l => ({ a: byKey().get(l.a)!, b: byKey().get(l.b)!, width: 1 + l.count / most }))
    })
    const places = createMemo(() => new Map(props.node.children.map(c => [c, props.screen.at(c.rect)])))
    const over = createMemo(() => [...places().values()])
    const middle = (n: MapNode) => {
        const r = places().get(n)!
        return { x: r.x + r.w / 2, y: r.y + r.h / 2 }
    }
    return (
        <Show when={props.node.children.length} fallback={<MapNotes node={props.node} screen={props.screen} />}>
            <svg class={styles.links} aria-hidden="true" data-lit={focus() ? '' : undefined}>
                <For each={lines()}>
                    {l => <path d={cutLine(middle(l.a), middle(l.b), over())} stroke-width={l.width} />}
                </For>
            </svg>
            <For each={props.node.children}>
                {child => <MapBox node={child} screen={props.screen} state={stateOf(child.group!.key)} />}
            </For>
        </Show>
    )
}

export default MapInside
