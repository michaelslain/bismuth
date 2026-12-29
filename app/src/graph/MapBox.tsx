import { createMemo, For, Match, Show, Switch, type Component } from 'solid-js'
import { displayWidth } from '../editor/tableModel'
import { plural } from '../plural'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import MapInside from './MapInside'
import { clip, insideOf, type MapNode } from './nestedMap'
import type { MapScreen } from './mapScreen'
import styles from './MapBox.module.css'

export type MapBoxProps = {
    node: MapNode
    screen: MapScreen
    /** `lit` holds a note a person is looking for, `dim` steps back for one that does. */
    state?: 'lit' | 'dim'
}

/** How far past the pane a box is still drawn, px. */
const PAST = 24

/** One group on the map as a typed box: its name and how many notes it holds set into the top edge.
 *  With little room it is its name alone; with more, a list of what is in it; with enough, the
 *  things themselves. A click goes to it. */
const MapBox: Component<MapBoxProps> = props => {
    const group = () => props.node.group!
    const full = createMemo(() => props.screen.at(props.node.rect))
    /** The part of it on the pane. A box can be far bigger than the pane. */
    const cut = createMemo(() => {
        const r = full()
        const pane = props.screen.pane()
        const x0 = Math.max(-PAST, r.x)
        const y0 = Math.max(-PAST, r.y)
        const x1 = Math.min(pane.w + PAST, r.x + r.w)
        const y1 = Math.min(pane.h + PAST, r.y + r.h)
        return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, left: x0 === r.x, top: y0 === r.y, right: x1 === r.x + r.w, bottom: y1 === r.y + r.h }
    })
    const inside = createMemo(() => insideOf(props.node, props.screen.zoom(), props.screen.cell()))
    /** Its top edge is off the pane: the name stays at the top of the pane, unless a box in it is up there too. */
    const pinned = createMemo(() => {
        const r = full()
        const row = props.screen.cell().h
        const high = (b: { y: number; h: number }) => b.y < row * 1.2 && b.y + b.h > 0
        return r.y < 0 && r.y + r.h > row * 3 && (inside() !== 'open' || !props.node.children.some(c => high(props.screen.at(c.rect))))
    })
    const sideClass = () => `${styles.side} ${cut().top ? styles.below : ''} ${cut().bottom ? styles.above : ''}`
    const seen = createMemo(() => cut().w > 0 && cut().h > 0)
    const cols = createMemo(() => Math.floor(full().w / props.screen.cell().w))
    const rows = createMemo(() => Math.floor(full().h / props.screen.cell().h))
    const rule = createMemo(() => '-'.repeat(Math.max(0, Math.ceil(cut().w / props.screen.cell().w))))
    const side = createMemo(() => '|\n'.repeat(Math.max(0, Math.ceil(cut().h / props.screen.cell().h))))
    const name = () => clip(group().name, Math.max(3, cols() - `${group().nodes.length}`.length - (inside() === 'name' ? 5 : 8)))

    type Row = { glyph: string; label: string; to?: MapNode }
    const all = createMemo((): Row[] =>
        props.node.children.length
            ? props.node.children.filter(c => c.group!.hub !== null).map(c => ({ glyph: '+', label: c.group!.name, to: c }))
            : group().nodes.filter(n => displayWidth(n.label) && n.label.toLowerCase() !== group().name.toLowerCase()).slice(0, 24).map(n => ({ glyph: props.screen.glyph(n.id), label: n.label })),
    )
    const room = () => Math.max(0, rows() - 2)
    /** The last line says how many groups are not named. Notes are only ever a taste. */
    const over = () => (props.node.children.length && all().length > room() ? all().length - Math.max(0, room() - 1) : 0)
    const list = createMemo(() => all().slice(0, over() ? room() - 1 : room()))

    return (
        <Show when={seen()}>
            <div
                class={styles.box}
                classList={{ [styles.dim!]: props.state === 'dim', [styles.lit!]: props.state === 'lit' }}
                style={{
                    color: props.screen.colorOf(props.node),
                    left: `${cut().x}px`,
                    top: `${cut().y}px`,
                    width: `${cut().w}px`,
                    height: `${cut().h}px`,
                }}
                onPointerEnter={() => props.screen.onHover(props.node)}
                onPointerLeave={() => props.screen.onHover(props.node.parent?.group ? props.node.parent : null)}
            >
                <PlainButton
                    class={styles.whole}
                    aria-label={`Open ${group().name}, ${plural(group().nodes.length, 'note')}`}
                    data-testid="group-box"
                    data-inside={inside()}
                    onClick={() => props.screen.onEnter(props.node)}
                    onFocus={() => props.screen.onHover(props.node)}
                    onBlur={() => props.screen.onHover(null)}
                />
                <Switch>
                    <Match when={inside() === 'name'}>
                        <Text as="span" inherit class={styles.line}>
                            [ <Text as="span" inherit weight="bold" class={styles.name}>{name()}</Text>{' '}
                            <Text as="span" size="inherit" tone="muted">{group().nodes.length}</Text> ]
                        </Text>
                    </Match>
                    <Match when={true}>
                        <Show when={cut().left}>
                            <Text as="span" inherit class={`${sideClass()} ${styles.left}`} aria-hidden="true">{side()}</Text>
                        </Show>
                        <Show when={cut().right}>
                            <Text as="span" inherit class={`${sideClass()} ${styles.right}`} aria-hidden="true">{side()}</Text>
                        </Show>
                        <Show when={cut().bottom}>
                            <Text as="span" inherit class={`${styles.edge} ${styles.floor}`} aria-hidden="true">
                                <Text as="span" inherit class={styles.rule}>{cut().left ? '+' : '-'}{rule()}</Text>
                                <Text as="span" inherit>{cut().right ? '+' : '-'}</Text>
                            </Text>
                        </Show>
                        <Show when={cut().top || pinned()}>
                            <Text as="span" inherit class={`${styles.edge} ${styles.head} ${pinned() ? styles.held : ''}`} style={{ top: `${pinned() ? -cut().y : 0}px` }}>
                                <Text as="span" inherit class={styles.rule}>
                                    {cut().left ? '+-- ' : '------ '}
                                    <Text as="span" inherit weight="bold" class={styles.name}>{name()}</Text>{' '}
                                    <Text as="span" size="inherit" tone="muted">{group().nodes.length}</Text> {rule()}
                                </Text>
                                <Text as="span" inherit>{cut().right ? '+' : '-'}</Text>
                            </Text>
                        </Show>
                        <Show when={inside() === 'list'}>
                            <div class={styles.list} style={{ left: `${full().x - cut().x}px`, top: `${full().y - cut().y}px`, width: `${full().w}px` }}>
                                <For each={list()}>
                                    {row => (
                                        <Show
                                            when={row.to}
                                            fallback={
                                                <Text as="span" inherit class={styles.row}>
                                                    {row.glyph} <Text as="span" size="inherit" tone="default">{clip(row.label, cols() - 6)}</Text>
                                                </Text>
                                            }
                                        >
                                            {to => (
                                                <PlainButton
                                                    class={`${styles.row} ${styles.inner}`}
                                                    aria-label={`Open ${row.label}, ${plural(to().group!.nodes.length, 'note')}`}
                                                    onClick={() => props.screen.onEnter(to())}
                                                >
                                                    {row.glyph} <Text as="span" size="inherit" tone="default" class={styles.label}>{clip(row.label, cols() - 7 - `${to().group!.nodes.length}`.length)}</Text>{' '}
                                                    <Text as="span" size="inherit" tone="muted">{to().group!.nodes.length}</Text>
                                                </PlainButton>
                                            )}
                                        </Show>
                                    )}
                                </For>
                                <Show when={over()}>
                                    <Text as="span" inherit tone="muted" class={styles.row}>
                                        {'  '}{over()} {list().length ? 'more' : 'groups'}
                                    </Text>
                                </Show>
                            </div>
                        </Show>
                    </Match>
                </Switch>
            </div>
            <Show when={inside() === 'open'}>
                <MapInside node={props.node} screen={props.screen} />
            </Show>
        </Show>
    )
}

export default MapBox
