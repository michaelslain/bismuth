import { createEffect, createMemo, createSignal, Match, onCleanup, onMount, Switch, type Component } from 'solid-js'
import { findNote, type LiveGraphSpec } from '../editor/liveGraphSpec'
import { GraphView } from '../GraphView'
import { settings } from '../settings'
import BlockFrame from '../ui/BlockFrame'
import EmptyState from '../ui/EmptyState'
import Text from '../ui/Text'
import { selectDisplayGraph } from './displayGraph'
import { vaultGraph } from './vaultGraph'
import styles from './LiveGraph.module.css'

export type LiveGraphProps = {
    spec: LiveGraphSpec
    /** Show the block's source. Absent where the text cannot be edited. */
    onReveal?: () => void
}

/** The vault's own graph inside a note, as the app holds it: it follows every change. */
const LiveGraph: Component<LiveGraphProps> = props => {
    const [seen, setSeen] = createSignal(false)
    let host!: HTMLDivElement
    onMount(() => {
        // Off screen the field stops drawing, so a page of graphs costs what is in view.
        const watch = new IntersectionObserver(all => setSeen(all[all.length - 1]!.isIntersecting))
        watch.observe(host)
        // Two fingers scroll the page past the graph; a pinch, or a scroll with Cmd or Ctrl, zooms it.
        const passScroll = (e: WheelEvent) => {
            if (!e.ctrlKey && !e.metaKey) e.stopPropagation()
        }
        host.addEventListener('wheel', passScroll, { capture: true, passive: true })
        onCleanup(() => {
            watch.disconnect()
            host.removeEventListener('wheel', passScroll, { capture: true })
        })
    })

    const centre = createMemo(() => {
        const source = vaultGraph()
        return source && props.spec.around ? findNote(source.graph, props.spec.around) : undefined
    })
    const problem = () => {
        if (props.spec.error) return props.spec.error
        if (props.spec.mode !== '2nd' && !settings.daemon.enabled)
            return 'the memory graph needs the daemon, which is off in this vault'
        const source = vaultGraph()
        if (source?.graph.nodes.length && props.spec.around && !centre())
            return `no note called ${props.spec.around}`
    }
    const graph = createMemo(() => {
        const source = vaultGraph()
        if (!source || problem()) return undefined
        return selectDisplayGraph(props.spec.mode, {
            graph: source.graph,
            local: centre() !== undefined,
            activeId: centre() ?? null,
        })
    })

    // The two brains apart have layouts of their own, computed when something first shows them.
    createEffect(() => {
        const source = vaultGraph()
        if (!source || !seen() || centre() || props.spec.mode === 'both') return
        if (!source.graph.views?.[props.spec.mode === '2nd' ? 'second' : 'third']) source.needViews()
    })

    return (
        <BlockFrame title={props.spec.title} frame={props.spec.frame} onEdit={props.onReveal}>
            <div ref={host} class={styles.field} style={{ height: problem() ? undefined : `${props.spec.height}px` }}>
                <Switch>
                    <Match when={problem()}>
                        <Text as="div" size="ui" tone="danger">
                            live-graph // {problem()}
                        </Text>
                    </Match>
                    <Match when={vaultGraph()?.loaded && graph()?.nodes.length === 0}>
                        <EmptyState compact fill title={props.spec.mode === '3rd' ? 'no memories yet' : 'no notes yet'} />
                    </Match>
                    <Match when={graph()}>
                        <GraphView
                            graph={graph()!}
                            layoutPending={vaultGraph()?.graph.layoutPending}
                            communitySource={vaultGraph()?.graph}
                            onOpen={id => vaultGraph()?.open(id)}
                            mode={props.spec.mode}
                            setMode={() => {}}
                            local={centre() !== undefined}
                            active={centre() ?? null}
                            visible={seen()}
                            fill
                            bare
                        />
                    </Match>
                </Switch>
            </div>
        </BlockFrame>
    )
}

export default LiveGraph
