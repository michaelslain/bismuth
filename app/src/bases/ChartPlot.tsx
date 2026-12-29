// app/src/bases/ChartPlot.tsx — the ONLY importer of ChartPlot.module.css.
// A base's line chart, drawn by the library that draws a note's ```vega-lite plots, in the same
// inks. It measures the box it is given, draws the spec for it, and draws again when the box, the
// spec, the theme or the interface font changes; the last drawing stays up meanwhile. The SVG takes no
// pointer: whatever a view lays over it (`children`) is placed from where each bucket drew.
import {
    createEffect,
    createMemo,
    createSignal,
    on,
    onCleanup,
    onMount,
    Show,
    type Component,
    type JSX,
} from 'solid-js'
import { renderChart } from '../editor/diagramRender'
import { drawPlotMath } from '../editor/plotMath'
import type { DrawnChart } from '../editor/vegaDraw'
import type { PlotSpec } from '../editor/vegaSpec'
import { themeEpoch } from '../themeEpoch'
import ErrorText from '../ui/ErrorText'
import LoadingDots from '../ui/LoadingDots'
import Text from '../ui/Text'
import { BUCKETS, type ChartBox } from './chartSpec'
import styles from './ChartPlot.module.css'

export type ChartPlotProps = {
    /** The chart for a box. Its layer named `BUCKETS` holds one mark a bucket. */
    spec: (box: ChartBox) => PlotSpec
    /** Laid over the drawing, in its own pixels. Called once, with what is drawn now. */
    children?: (drawn: () => DrawnChart) => JSX.Element
    class?: string
}

/** How long the first drawing may take before the loading dots show. */
const SLOW_MS = 300

const ChartPlot: Component<ChartPlotProps> = props => {
    let host!: HTMLDivElement
    let probe!: HTMLSpanElement
    const [box, setBox] = createSignal<ChartBox | null>(null, {
        equals: (a, b) =>
            a?.width === b?.width && a?.height === b?.height && a?.letter === b?.letter,
    })
    const [drawn, setDrawn] = createSignal<DrawnChart | null>(null)
    const [error, setError] = createSignal<string | null>(null)
    const [slow, setSlow] = createSignal(false)

    const measure = () => {
        // Hidden, or in a pane not laid out yet: there is no box to draw for.
        if (!host.clientWidth) return
        setBox({
            width: host.clientWidth,
            height: host.clientHeight,
            letter: probe.getBoundingClientRect().width / 10,
        })
    }
    onMount(() => {
        measure()
        // The probe's own box changes when the interface font lands: every label is measured again.
        const watch = new ResizeObserver(measure)
        watch.observe(host)
        watch.observe(probe)
        const timer = setTimeout(() => setSlow(true), SLOW_MS)
        onCleanup(() => {
            watch.disconnect()
            clearTimeout(timer)
        })
    })

    const spec = createMemo(() => {
        const at = box()
        return at && props.spec(at)
    })

    // One drawing at a time, then the newest: a pane being dragged asks far faster than one takes.
    let busy = false
    let stale = false
    let gone = false
    onCleanup(() => (gone = true))
    const draw = async () => {
        const now = spec()
        if (!now) return
        if (busy) {
            stale = true
            return
        }
        busy = true
        const result = await renderChart(now, BUCKETS, host)
        busy = false
        if (gone) return
        if ('error' in result) setError(result.error)
        else {
            setError(null)
            setDrawn(result)
        }
        if (stale) {
            stale = false
            void draw()
        }
    }
    createEffect(on([spec, themeEpoch], () => void draw()))

    return (
        <div
            ref={host}
            class={`${styles.plot} ${props.class ?? ''}`}
            data-chart-plot={drawn() ? 'drawn' : ''}
        >
            <Text as="span" inherit ref={probe} class={styles.probe} aria-hidden="true">
                0000000000
            </Text>
            <Show
                when={!error()}
                fallback={<ErrorText>{`could not draw the chart // ${error()}`}</ErrorText>}
            >
                <Show
                    when={drawn()}
                    fallback={
                        <div class={styles.waiting}>
                            {slow() && <LoadingDots label="drawing chart" />}
                        </div>
                    }
                >
                    {now => {
                        let el!: HTMLDivElement
                        const view = (
                            <div class={styles.drawing}>
                                {/* What it says is in the readout and in the names of what lies over it. */}
                                <div ref={el} class={styles.svg} aria-hidden="true" innerHTML={now().svg} />
                                {props.children?.(now)}
                            </div>
                        )
                        createEffect(() => {
                            now()
                            onCleanup(drawPlotMath(el))
                        })
                        return view
                    }}
                </Show>
            </Show>
        </div>
    )
}

export default ChartPlot
