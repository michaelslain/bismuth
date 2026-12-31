import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type Component } from 'solid-js'
import type { GraphEdge } from '../../../core/src/graph'
import { matchesKeybinding } from '../keybindings'
import { settings } from '../settings'
import { prefersReducedMotion } from '../smoothScroll'
import Text from '../ui/Text'
import MapInside from './MapInside'
import { LOOSE_COLOR } from './groupColors'
import { buildMap, nodeAt, nodeLike, nodeOfNote, placeOf, type MapNode } from './nestedMap'
import { boxesFor, type Nest, type NoteGroup, type Step } from './groupNest'
import { between, boxInView, boxUnder, cameraIn, cameraOver, carry, clampCamera, deepest, ledInto, near, onPane, REST, towards, zoomAt, zoomFigure, type Camera, type Size } from './mapCamera'
import type { MapScreen } from './mapScreen'
import styles from './GroupMap.module.css'

/** Moves the camera from outside. */
export type MapControls = {
    /** To the box these steps lead to; none is the whole map. */
    flyTo: (steps: Step[]) => void
    /** To a group, wherever on the map it is. False when it has no box of its own there. */
    flyToGroup: (group: NoteGroup, covered?: number) => boolean
    /** To the box that shows this note. */
    flyToNote: (id: string) => void
}

/** Where the camera was, on a pane of what size, and how many notes the box it was in held. */
export type MapPlace = { steps: Step[]; camera: Camera; pane: Size; size: number }

export type GroupMapProps = {
    nest: Nest
    edges: GraphEdge[]
    /** The slider's level, and the levels picked inside groups. */
    top: number
    shown?: ReadonlyMap<string, number>
    /** Key of an outermost group to colour (groupColors.ts). What is inside wears it too. */
    colors: Map<string, string>
    /** The character a note has on the graph: `.`, `o` or `@`. */
    glyph: (id: string) => string
    /** Notes being looked for: what holds them stays lit and the rest steps back. */
    lit?: ReadonlySet<string> | null
    /** Height at the bottom kept clear, in px: the status line lies over it. */
    floor?: number
    /** Where to start; all of it in view without one. */
    start?: MapPlace
    /** Where the map was as it goes. */
    onLeave?: (place: MapPlace) => void
    onNote: (id: string) => void
    /** The box the camera is in. */
    onPlace?: (steps: Step[]) => void
    onRoom?: (boxes: number) => void
    onZoom?: (percent: number) => void
    onHover?: (what: { group: MapNode } | { note: string } | null) => void
    controls?: (controls: MapControls) => void
}

const FLY_MS = 420
/** How fast the camera catches up with the wheel, ms. */
const GLIDE_MS = 70
/** Zoom for each px of wheel travel; a click of a wheel is about 120. */
const WHEEL_ZOOM = 0.0022
/** A pinch reports far smaller steps. */
const PINCH_ZOOM = 0.012
const KEY_ZOOM = 1.5
/** How strongly zooming in on bare ground leads to what is nearest. */
const PULL = 1.6
/** A press that moves further than this is a drag. */
const DRAG_PX = 4

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)

/** The groups of the graph as one map of typed boxes inside boxes. The wheel zooms without a break
 *  from the broadest groups down to the notes, a drag moves, a click flies to a box. */
const GroupMap: Component<GroupMapProps> = props => {
    let root!: HTMLDivElement
    let probe!: HTMLElement
    const [box, setBox] = createSignal({ w: 0, h: 0, cellW: 0, cellH: 0 })
    const pane = createMemo(() => ({ w: box().w, h: box().h }))
    const cell = createMemo(() => ({ w: box().cellW, h: box().cellH }))
    const ready = () => pane().w > 0 && pane().h > 0 && cell().w > 0
    /** The app can be scaled as a whole: px on the screen are not px of the pane. */
    const scale = () => root.getBoundingClientRect().width / root.clientWidth || 1
    const measure = () => {
        const c = probe.getBoundingClientRect()
        const k = scale()
        const next = { w: root.clientWidth, h: root.clientHeight, cellW: c.width / 10 / k, cellH: c.height / k }
        const now = untrack(box)
        // A hidden pane has no size; it keeps the one it had.
        if (next.w && next.h && (Object.keys(next) as (keyof typeof next)[]).some(k => next[k] !== now[k])) setBox(next)
    }

    const room = createMemo(() => boxesFor(pane().w, pane().h))
    const map = createMemo(() =>
        buildMap({ nest: props.nest, edges: props.edges, top: props.top, shown: props.shown, most: room(), width: pane().w, height: pane().h }),
    )
    const [camera, setCamera] = createSignal<Camera>(REST)
    const [hovered, setHovered] = createSignal<MapNode | null>(null)
    /** The box a click went to, until the wheel or a drag takes over. */
    const [target, setTarget] = createSignal<MapNode | null>(null)
    const place = createMemo(() => (!ready() ? map() : (target() ?? boxInView(map(), camera(), pane()))))
    /** While true a box made anew does not fade in: it was there before. */
    const [still, setStill] = createSignal(false)

    let hovers = 0
    const hover = (node: MapNode | null, note?: string) => {
        const nth = ++hovers
        const say = () =>
            batch(() => {
                setHovered(node)
                props.onHover?.(note !== undefined ? { note } : node?.group ? { group: node } : null)
            })
        if (node) say()
        // What is under the pointer can be taken away while the map is being redrawn: said a moment
        // later, so that nothing changes in the middle of that.
        else queueMicrotask(() => nth === hovers && say())
    }

    /** Where to start, until a person moves: the pane can take a few sizes before it settles, and a small
     *  one has other boxes. */
    let held = untrack(() => props.start)

    // ---- moving -----------------------------------------------------------
    let goal: Camera = REST
    let flight: { from: Camera; start: number } | null = null
    let frame = 0
    let last = 0
    const tick = (now: number) => {
        frame = 0
        // After a stall a frame can carry a time from before the wheel that asked for it.
        const dt = Math.max(0, Math.min(64, now - last))
        last = now
        const at = untrack(camera)
        let next: Camera
        if (flight) {
            const t = Math.max(0, Math.min(1, (now - flight.start) / FLY_MS))
            next = t < 1 ? between(flight.from, goal, ease(t)) : goal
            if (t >= 1) flight = null
        } else next = near(at, goal, untrack(pane)) ? goal : between(at, goal, 1 - Math.exp(-dt / GLIDE_MS))
        setCamera(next)
        if (next !== goal) frame = requestAnimationFrame(tick)
    }
    const move = (to: Camera, how: 'glide' | 'fly' | 'jump') => {
        goal = to
        flight = null
        if (how === 'jump' || prefersReducedMotion()) {
            cancelAnimationFrame(frame)
            frame = 0
            setCamera(to)
            return
        }
        if (how === 'fly') flight = { from: untrack(camera), start: performance.now() }
        if (!frame) {
            last = performance.now()
            frame = requestAnimationFrame(tick)
        }
    }
    const flyInto = (node: MapNode, to: Camera) => {
        held = undefined
        setTarget(node)
        move(to, 'fly')
    }
    const goTo = (node: MapNode, at?: { x: number; y: number }) => flyInto(node, cameraIn(node, pane(), cell(), at))
    const zoomTo = (factor: number, x: number, y: number, how: 'glide' | 'fly' = 'glide') => {
        if (press?.moved) return
        held = undefined
        setTarget(null)
        const p = pane()
        // Two turns of the wheel in one frame add up: the next starts from where the last one goes.
        const from = goal
        const under = boxUnder(map(), from.x + x / from.z, from.y + y / from.z, from.z * Math.max(1, factor), 40)
        const most = deepest(under, p, cell())
        const z = factor > 1 ? Math.max(from.z, Math.min(from.z * factor, most)) : from.z * factor
        const to = zoomAt(from, Math.max(Math.min(1, from.z), z), x, y)
        // At its closest a box of notes settles in view; bare ground still leads to a box to go into.
        if (z > from.z || (factor > 1 && under.children.length)) {
            const at = { x: from.x + x / from.z, y: from.y + y / from.z }
            const lead = towards(map(), at.x, at.y, from.z)
            const pull = Math.min(0.6, Math.log(factor) * PULL)
            to.x += (lead.x - at.x) * pull
            to.y += (lead.y - at.y) * pull
        }
        move(clampCamera(factor > 1 ? ledInto(to, from, under, p, most) : to, p, from), how)
    }

    /** The box these steps lead to, or the one that took its place: a pane with less room has broader ones. */
    const boxAt = (on: MapNode, steps: Step[], size: number) => {
        const node = nodeAt(on, steps)
        const hub = steps.at(-1)?.hub
        return node.steps.length < steps.length && hub ? nodeLike(on, hub, size) : node
    }
    // A rebuilt map (the slider, a refresh, another size) keeps the box a person is in where it was.
    let settle: ReturnType<typeof setTimeout> | undefined
    createEffect(
        on([map, pane], ([next, size], before) => {
            if (!size.w || !ready()) return
            hover(null)
            if (held) {
                const node = boxAt(next, held.steps, held.size)
                const same = held.pane.w === size.w && held.pane.h === size.h && node.steps.length === held.steps.length
                move(same ? held.camera : cameraIn(node, size, cell()), 'jump')
                return
            }
            if (!before?.[1].w) return
            const [old, oldSize] = before
            const was = untrack(target) ?? boxInView(old, goal, oldSize)
            const now = boxAt(next, was.steps, was.group?.nodes.length ?? 1)
            let from = was
            if (!now.parent) while (from.parent) from = from.parent
            setStill(true)
            clearTimeout(settle)
            settle = setTimeout(() => setStill(false), 300)
            const shift = (c: Camera) => (now.parent || size.w === oldSize.w ? carry(c, from.rect, now.rect, size) : clampCamera({ x: (c.x * size.w) / oldSize.w, y: (c.y * size.h) / oldSize.h, z: c.z }, size, c))
            if (untrack(target)) setTarget(now)
            // One on its way goes on, to where that is now.
            if (flight) flight.from = shift(flight.from)
            setCamera(c => shift(c))
            goal = shift(goal)
            const resized = size.w !== oldSize.w || size.h !== oldSize.h
            if (resized && now.parent && boxInView(next, goal, size) !== now) move(cameraIn(now, size, cell()), 'jump')
        }),
    )

    // ---- the hands --------------------------------------------------------
    const local = (e: { clientX: number; clientY: number }) => {
        const r = root.getBoundingClientRect()
        const k = scale()
        return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }
    }
    const onWheel = (e: WheelEvent) => {
        e.preventDefault()
        if (!ready()) return
        const px = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * pane().h : e.deltaY
        const { x, y } = local(e)
        zoomTo(Math.exp(-Math.max(-300, Math.min(300, px)) * (e.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM)), x, y)
    }
    let press: { id: number; x: number; y: number; from: Camera; moved: boolean } | null = null
    let dragged = false
    const onDown = (e: PointerEvent) => {
        dragged = false
        if (e.button === 0 && e.isPrimary) press = { id: e.pointerId, ...local(e), from: goal, moved: false }
    }
    const onMove = (e: PointerEvent) => {
        if (press?.id !== e.pointerId) return
        // Let go where this never heard of it.
        if (!(e.buttons & 1)) return void (press = null)
        const { x, y } = local(e)
        if (!press.moved && Math.hypot(x - press.x, y - press.y) < DRAG_PX) return
        if (!press.moved) {
            press.moved = dragged = true
            held = undefined
            setTarget(null)
            press.from = untrack(camera)
            root.setPointerCapture?.(e.pointerId)
        }
        const c = press.from
        move(clampCamera({ ...c, x: c.x - (x - press.x) / c.z, y: c.y - (y - press.y) / c.z }, pane(), c), 'jump')
    }
    const onLost = (e: PointerEvent) => {
        // A touch is first held by the button under it; the map taking it over is not the end of it.
        if (e.target === root) onUp(e)
    }
    const onUp = (e: PointerEvent) => {
        if (press?.id === e.pointerId) press = null
    }
    /** The click that ends a drag is not a click on what is under it. */
    const onClick = (e: MouseEvent) => {
        // A key press is a click of its own.
        if (!dragged || !e.detail) return
        dragged = false
        e.stopPropagation()
        e.preventDefault()
    }
    const onKey = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null
        if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
        if (root.offsetParent === null || !ready()) return
        const keys = settings.keybindings
        if (matchesKeybinding(e, keys['graph-reset-view'])) goTo(map())
        else if (matchesKeybinding(e, keys['graph-focus-node'])) goTo(hovered() ?? map())
        else if (matchesKeybinding(e, keys['graph-zoom-in'])) zoomTo(KEY_ZOOM, pane().w / 2, pane().h / 2)
        else if (matchesKeybinding(e, keys['graph-zoom-out'])) zoomTo(1 / KEY_ZOOM, pane().w / 2, pane().h / 2)
    }

    onMount(() => {
        const ro = new ResizeObserver(measure)
        ro.observe(root)
        ro.observe(probe)
        measure()
        window.addEventListener('keydown', onKey)
        props.controls?.({
            flyTo: steps => goTo(nodeAt(map(), steps)),
            flyToGroup: (group, covered = 0) => {
                const to = placeOf(map(), group)
                to.rect ? flyInto(to.node, cameraOver(to.rect, to.node, pane(), cell(), to.at, covered)) : flyInto(to.node, cameraIn(to.node, pane(), cell(), undefined, covered))
                return !to.rect
            },
            flyToNote: id => {
                const node = nodeOfNote(map(), id)
                goTo(node, node.notes.find(n => n.node.id === id))
            },
        })
        onCleanup(() => {
            ro.disconnect()
            window.removeEventListener('keydown', onKey)
            cancelAnimationFrame(frame)
            clearTimeout(settle)
            hover(null)
            if (held || left.pane.w) props.onLeave?.(held ?? { ...left, camera: goal })
        })
    })

    createEffect(() => props.onRoom?.(room()))
    createEffect(() => props.onZoom?.(zoomFigure(camera().z)))
    /** Kept beside the signals: reading one while the map goes away would run what is going with it. */
    let left: Omit<MapPlace, 'camera'> = { steps: [], pane: { w: 0, h: 0 }, size: 1 }
    createEffect(on([place, pane], ([node, size]) => (left = { steps: node.steps, pane: size, size: node.group?.nodes.length ?? 1 })))
    createEffect(on(place, node => props.onPlace?.(node.steps)))

    const outermost = (node: MapNode) => {
        let n = node
        while (n.parent?.group) n = n.parent
        return n
    }
    const screen: MapScreen = {
        at: r => onPane(r, camera()),
        pane,
        cell,
        zoom: () => camera().z,
        colorOf: node => {
            const top = outermost(node).group
            return (top && node.group?.hub !== null && props.colors.get(top.key)) || LOOSE_COLOR
        },
        glyph: id => props.glyph(id),
        lit: () => props.lit ?? null,
        hovered,
        onHover: node => hover(node),
        onHoverNote: (id, node) => hover(node, id ?? undefined),
        onEnter: goTo,
        onNote: id => props.onNote(id),
    }

    return (
        <div
            class={styles.map}
            style={{ bottom: `${props.floor ?? 0}px`, '--dur-grow': still() ? '0ms' : undefined }}
            ref={root}
            data-testid="group-map"
            on:wheel={{ handleEvent: onWheel, passive: false }}
            on:click={{ handleEvent: onClick, capture: true }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onLostPointerCapture={onLost}
        >
            <Text as="span" inherit ref={probe} class={styles.probe} aria-hidden="true">
                0000000000
            </Text>
            {ready() && <MapInside node={map()} screen={screen} />}
        </div>
    )
}

export default GroupMap
