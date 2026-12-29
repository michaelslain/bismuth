import { Show, createEffect, createMemo, createSignal, type Component } from 'solid-js'
import type { Row } from '../../../core/src/bases/types'
import { buildChartData } from '../../../core/src/bases/chart'
import { fitTrend, type TrendFit } from '../../../core/src/bases/trend'
import { chartDefinitionLatex, trendLatex } from '../../../core/src/bases/chartLatex'
import { chartCaption, bucketReadout, formatValue } from '../../../core/src/bases/chartText'
import type { DrawnChart } from '../editor/vegaDraw'
import Tex from '../ui/Tex'
import { isActivateKey } from '../ui/widgetKeys'
import ChartFrame from './ChartFrame'
import ChartPlot from './ChartPlot'
import Readout from '../ui/Readout'
import ChartDrill from './ChartDrill'
import { lineSpec } from './chartSpec'
import type { ChartViewProps } from './chartViewProps'
import { arrowDirection, nearestIndex, stepIndex } from './plotKeys'
import styles from './LineView.module.css'

/** A value over time, or over names, as a line. Pointing at it picks the nearest bucket. */
export const LineView: Component<ChartViewProps> = props => {
    const rows = createMemo<Row[]>(() => props.result.groups.flatMap(g => g.rows))
    const data = createMemo(() => buildChartData(rows(), props.result.view))
    const [hoverKey, setHoverKey] = createSignal<string | null>(null)
    const [drillKey, setDrillKey] = createSignal<string | null>(null)

    const fit = createMemo<TrendFit | null>(() =>
        fitTrend(data().points, { isDate: data().isDate, bin: data().bin }),
    )
    const pointAt = (key: string | null) =>
        key === null ? undefined : data().points.find(p => p.key === key)

    const readoutParts = createMemo(() => {
        const p = pointAt(hoverKey())
        if (p) return bucketReadout(p.label, p.value, p.rows.length, data().aggregate)
        const pts = data().points
        if (pts.length === 0) return [chartCaption(data())]
        const top = pts.reduce((a, b) => (b.value > a.value ? b : a))
        return [chartCaption(data()), `peak ${formatValue(top.value)} (${top.label})`]
    })

    // A data change can drop the bucket that was pointed at or open.
    createEffect(() => {
        if (!pointAt(hoverKey())) setHoverKey(null)
        if (!pointAt(drillKey())) setDrillKey(null)
    })

    const toggleDrill = (key: string | null) => {
        if (key !== null) setDrillKey(k => (k === key ? null : key))
    }

    /** The bucket nearest a pointer over the plot. */
    const keyAt = (e: MouseEvent & { currentTarget: HTMLElement }, drawn: DrawnChart) => {
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left
        const i = nearestIndex(drawn.marks.map(m => m.x), x)
        return i === null ? null : drawn.marks[i]!.key
    }

    // The arrows, Home and End move between points; Enter or Space opens the notes behind one.
    const onKeyDown = (e: KeyboardEvent) => {
        if (isActivateKey(e)) {
            // With no point picked the key is still swallowed, so Space does not scroll the page.
            e.preventDefault()
            toggleDrill(hoverKey())
            return
        }
        const dir = arrowDirection(e)
        if (!dir) return
        e.preventDefault()
        const pts = data().points
        const now = pts.findIndex(p => p.key === hoverKey())
        const next = stepIndex(now < 0 ? null : now, dir, pts.length)
        setHoverKey(next === null ? null : pts[next]!.key)
    }

    return (
        <ChartFrame
            empty={data().points.length === 0}
            readout={
                <Readout parts={readoutParts()} tone={hoverKey() !== null ? 'default' : 'muted'} />
            }
            footer={
                <div class={styles.footer}>
                    <Tex
                        class={styles.muted}
                        tex={'\\displaystyle ' + chartDefinitionLatex(data(), props.config.formulas)}
                    />
                    <Show when={fit()}>
                        {f => (
                            <Tex
                                class={styles.muted}
                                tex={'\\displaystyle ' + trendLatex(f())}
                            />
                        )}
                    </Show>
                </div>
            }
            drill={
                <Show when={pointAt(drillKey())}>
                    {p => (
                        <ChartDrill
                            title={p().label}
                            rows={p().rows.map(i => rows()[i])}
                            onOpen={props.onOpen}
                            onClear={() => setDrillKey(null)}
                        />
                    )}
                </Show>
            }
        >
            <div
                class={styles.line}
                tabIndex={-1}
                data-tab-home=""
                role="group"
                aria-label="line chart: arrow keys move between points, Enter opens the notes behind one"
                onBlur={() => setHoverKey(null)}
                onKeyDown={onKeyDown}
            >
                <ChartPlot
                    spec={box => lineSpec(data(), fit(), box)}
                >
                    {drawn => {
                        const picked = createMemo(() => {
                            const key = hoverKey() ?? drillKey()
                            return drawn().marks.find(m => m.key === key)
                        })
                        return (
                            <div
                                class={styles.reach}
                                onPointerMove={e => setHoverKey(keyAt(e, drawn()))}
                                onPointerLeave={() => setHoverKey(null)}
                                onClick={e => toggleDrill(keyAt(e, drawn()))}
                            >
                                <Show when={picked()}>
                                    {mark => (
                                        <>
                                            <div
                                                class={styles.guide}
                                                style={{
                                                    left: `${mark().x}px`,
                                                    top: `${drawn().plot.y}px`,
                                                    height: `${drawn().plot.h}px`,
                                                }}
                                            />
                                            {/* A value that is no number has a place in time and no height. */}
                                            <Show when={Number.isFinite(mark().y)}>
                                                <div
                                                    class={styles.dot}
                                                    data-chart-point={mark().key}
                                                    style={{ left: `${mark().x}px`, top: `${mark().y}px` }}
                                                />
                                            </Show>
                                        </>
                                    )}
                                </Show>
                            </div>
                        )
                    }}
                </ChartPlot>
            </div>
        </ChartFrame>
    )
}
