import { createMemo, createSignal, For, Match, Switch, type Component } from 'solid-js'
import AsciiMeter from '../ui/ascii/AsciiMeter'
import NoteLink from '../ui/NoteLink'
import Text from '../ui/Text'
import type { ChartGrid } from './chartColumns'
import type { ChartViewProps } from './chartViewProps'
import ChartFrame from './ChartFrame'
import { gaugeRows, type GaugeRow } from './gaugeRows'
import { rowNote } from './rowText'
import styles from './GaugeView.module.css'

/** The narrowest meter that still compares two values. A line with less room is drawn stacked. */
const MIN_CELLS = 8
const TILE_CELLS = 16
const BRACKETS = 2

const INK = { ok: undefined, warn: 'var(--warning)', stop: 'var(--danger)' } as const

const Name: Component<{ gauge: GaugeRow }> = props => (
    <Text as="div" inherit tone="muted" class={styles.name}>
        {rowNote(props.gauge.row) ? (
            <NoteLink path={rowNote(props.gauge.row)!} tone="title">
                {props.gauge.label}
            </NoteLink>
        ) : (
            props.gauge.label
        )}
    </Text>
)

/** A bar chart with a `max:`: one meter per row, measured against that max. `gauge:` picks a typed
 *  line, a name and value over a full-width meter, or a large number over a small one. */
const GaugeView: Component<ChartViewProps> = props => {
    const [grid, setGrid] = createSignal<ChartGrid>(
        { columns: 20, cellWidth: 0 },
        { equals: (a, b) => a.columns === b.columns && a.cellWidth === b.cellWidth },
    )
    const gauges = createMemo(() =>
        gaugeRows(
            props.result.groups.flatMap(g => g.rows),
            props.result.view,
            props.result.columns,
            name => {
                const type = props.config.properties?.[name]?.type
                return typeof type === 'object' ? type.unit : undefined
            },
        ),
    )
    const longest = (of: (g: GaugeRow) => string) => Math.max(0, ...gauges().map(g => of(g).length))
    const nameCells = createMemo(() => longest(g => g.label))
    const valueCells = createMemo(() => longest(g => g.value))
    // A blank cell each side of the meter.
    const lineCells = createMemo(() => grid().columns - nameCells() - valueCells() - 2 - BRACKETS)
    const look = () => {
        const asked = props.result.view.gauge ?? 'line'
        return asked === 'line' && lineCells() < MIN_CELLS ? 'stacked' : asked
    }
    const wide = () => grid().columns - BRACKETS
    return (
        <ChartFrame empty={gauges().length === 0} onGrid={setGrid}>
            <Switch>
                <Match when={look() === 'line'}>
                    <For each={gauges()}>
                        {g => (
                            <div class={styles.line} data-gauge={g.level}>
                                <div class={styles.lineName} style={{ width: `${nameCells() + 1}ch` }}>
                                    <Name gauge={g} />
                                </div>
                                <AsciiMeter value={g.share} width={lineCells()} color={INK[g.level]} />
                                <Text as="span" inherit class={styles.value}>
                                    {g.value}
                                </Text>
                            </div>
                        )}
                    </For>
                </Match>
                <Match when={look() === 'stacked'}>
                    <For each={gauges()}>
                        {g => (
                            <div class={styles.stacked} data-gauge={g.level}>
                                <div class={styles.over}>
                                    <Name gauge={g} />
                                    <Text as="span" inherit class={styles.value}>
                                        {g.value}
                                    </Text>
                                </div>
                                <AsciiMeter value={g.share} width={wide()} color={INK[g.level]} />
                            </div>
                        )}
                    </For>
                </Match>
                <Match when={look() === 'number'}>
                    <div class={styles.tiles}>
                        <For each={gauges()}>
                            {g => (
                                <div class={styles.tile} data-gauge={g.level}>
                                    <Text as="span" inherit class={styles.number}>
                                        {g.value}
                                    </Text>
                                    <Name gauge={g} />
                                    <AsciiMeter value={g.share} width={TILE_CELLS} color={INK[g.level]} />
                                </div>
                            )}
                        </For>
                    </div>
                </Match>
            </Switch>
        </ChartFrame>
    )
}

export default GaugeView
