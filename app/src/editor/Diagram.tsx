// app/src/editor/Diagram.tsx — the ONLY importer of Diagram.module.css.
// A ```mermaid fence drawn as its diagram, or a ```vega-lite fence as its plot: the note editor's
// block widget (diagramBlock.ts) and
// rendered-markdown hosts (drawDiagrams.ts) both mount this. It redraws when the source or the
// theme changes. A diagram wider than its column shrinks to fit down to MIN_SCALE, then scrolls. Until the draw lands (the library loads on first use) a placeholder holds the
// diagram's space: the size it drew at last time (diagramSizes.ts), so nothing below it jumps, with
// three loading dots in it once the draw is slow; no border, and never the source. A source the
// library cannot read stays as code under one `<lang> // <why>` line. A plot drawn from a base reads
// its rows first and redraws when they change; math in a plot's text is set over the SVG.
import {
    createEffect,
    createMemo,
    createResource,
    createSignal,
    Match,
    on,
    onCleanup,
    Switch,
    type Component,
} from 'solid-js'
import { changeAffectsView } from '../bases/changeRelevance'
import { lastChange, serverVersion } from '../serverVersion'
import CodeBlock from '../ui/CodeBlock'
import ErrorText from '../ui/ErrorText'
import LoadingDots from '../ui/LoadingDots'
import { themeEpoch } from '../themeEpoch'
import { createPlaced } from '../themeScope'
import { LABEL_GROUND_VAR, type DiagramInks, type DiagramLang } from './diagramInks'
import { currentInks, loadPlotData, renderDiagram, sourceBases, type DiagramResult } from './diagramRender'
import { diagramSize, rememberDiagramSize } from './diagramSizes'
import { drawPlotMath } from './plotMath'
import styles from './Diagram.module.css'

export type DiagramProps = {
    /** The fence's language: which library draws it. */
    lang: DiagramLang
    /** The fence's body. */
    source: string
    /** Draw in these inks instead of the live theme's (an export, a story). */
    inks?: DiagramInks
    /** A click on a flowchart box, with the id its source gives it. A box of class `linked` then
     *  looks like a link. */
    onNode?: (id: string) => void
    /** Called each time the diagram (or its error) lands, so a host can re-measure its height. */
    onDrawn?: () => void
    class?: string
}

/** How long a draw may take before the loading dots show in its placeholder. */
const SLOW_MS = 300

/** The smallest a diagram shrinks to fit its column, as a share of its natural width. Past it the
 *  diagram keeps this size and its block scrolls sideways: a long left-to-right chain shrunk all
 *  the way to a narrow pane drew 14px tall, too small to read. */
export const MIN_SCALE = 0.75

/** The first painted background at or above `el`, or null. */
function groundUnder(el: HTMLElement): string | null {
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor
        if (bg && bg !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(bg)) return bg
    }
    return null
}

/** The placeholder's height for a diagram that has never drawn, so its size is unknown. */
const UNKNOWN_HEIGHT = 160

/** Once the SVG is in place (after the `innerHTML` binding): floor its width at MIN_SCALE of its
 *  natural width (the drawers write that as the SVG's `max-width`), remember its natural size for the
 *  next placeholder, and point its edge-label halo at the colour the diagram actually sits on. */
const settle = (el: HTMLElement, source: string) =>
    queueMicrotask(() => {
        const svg = el.querySelector('svg')
        const natural = parseFloat(svg?.style.maxWidth ?? '')
        if (svg && natural > 0) {
            svg.style.minWidth = `${Math.round(natural * MIN_SCALE)}px`
            const box = svg.viewBox.baseVal
            if (box && box.width > 0)
                rememberDiagramSize(source, { w: natural, h: (natural * box.height) / box.width })
        }
        const ground = groundUnder(el)
        if (ground) el.style.setProperty(LABEL_GROUND_VAR, ground)
    })

/** The source's id of the flowchart box `target` is in, or null. mermaid ids a box's element
 *  `…flowchart-<id>-<count>`. */
const nodeId = (target: EventTarget | null): string | null =>
    (target as Element | null)?.closest('g.node')?.id.match(/flowchart-(.+)-\d+$/)?.[1] ?? null

/** The rows behind a plot's bases, read again when a vault change can reach them. Undefined for a
 *  diagram that draws from its source alone. */
function createPlotData(props: DiagramProps) {
    const refs = createMemo(() => sourceBases(props.lang, props.source))
    const [stale, setStale] = createSignal(0)
    const [data] = createResource(
        () => (refs().length ? { source: props.source, refs: refs(), stale: stale() } : null),
        async k => ({ source: k.source, ...(await loadPlotData(k.refs, serverVersion())) }),
    )
    createEffect(
        on(
            serverVersion,
            () => {
                if (!refs().length) return
                const read = data.latest
                // A base that could not be read is tried again on any change.
                const deps = read && 'deps' in read ? read.deps : [null]
                if (deps.some(d => changeAffectsView(lastChange(), d))) setStale(n => n + 1)
            },
            { defer: true },
        ),
    )
    // The draw follows what the rows say, so a change that leaves them alone redraws nothing.
    const said = createMemo(() => {
        const read = refs().length ? data.latest : undefined
        if (!read || read.source !== props.source) return undefined
        return JSON.stringify('rows' in read ? read.rows : read.error)
    })
    return {
        needed: () => refs().length > 0,
        said,
        latest: () => data.latest,
    }
}

const Diagram: Component<DiagramProps> = props => {
    let root: HTMLDivElement | undefined
    // the note may have a theme of its own, known once this block is in its page. Nothing is pending
    // till then: a pane waits for what is, and this waits for the pane.
    const placed = createPlaced(() => root)
    const plot = createPlotData(props)
    const [result] = createResource(
        () => {
            if (!props.inks && !placed()) return null
            const said = plot.said()
            if (plot.needed() && said === undefined) return null
            return {
                lang: props.lang,
                source: props.source,
                inks: props.inks,
                epoch: themeEpoch(),
                said,
            }
        },
        (k): Promise<DiagramResult> =>
            renderDiagram(k.lang, k.source, k.inks ?? currentInks(placed()), k.said === undefined ? undefined : plot.latest()),
    )
    const [slow, setSlow] = createSignal(false)
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    onCleanup(() => clearTimeout(timer))
    const drawn = () => {
        const r = result.latest
        return r && 'svg' in r ? r.svg : null
    }
    const error = () => {
        const r = result.latest
        return r && 'error' in r ? r.error : null
    }
    createEffect(() => {
        if (result.latest) queueMicrotask(() => props.onDrawn?.())
    })
    // The space the diagram will take: its natural width (shrunk to the column as the SVG would be)
    // and its aspect, or a default height when it has never drawn.
    const placeholderStyle = () => {
        const size = diagramSize(props.source)
        return size
            ? { width: `${size.w}px`, 'aspect-ratio': `${size.w} / ${size.h}` }
            : { height: `${UNKNOWN_HEIGHT}px` }
    }
    return (
        <div ref={root} class={`${styles.diagram} ${props.class ?? ''}`} data-diagram={props.lang}>
            <Switch>
                <Match when={drawn()}>
                    {svg => {
                        let el!: HTMLDivElement
                        const view = (
                            <div
                                class={`${styles.svg} ${props.onNode ? styles.opens : ''}`}
                                ref={el}
                                innerHTML={svg()}
                                onClick={e => {
                                    const id = nodeId(e.target)
                                    if (id !== null) props.onNode?.(id)
                                }}
                            />
                        )
                        // Again on every redraw: the new SVG has none of what was done to the last.
                        createEffect(() => {
                            svg()
                            settle(el, props.source)
                            if (props.lang === 'vega-lite') onCleanup(drawPlotMath(el))
                        })
                        return view
                    }}
                </Match>
                <Match when={error()}>
                    {why => (
                        <>
                            <CodeBlock class={styles.source}>{props.source}</CodeBlock>
                            <ErrorText class={styles.error}>
                                {`${props.lang} // ${why()}`}
                            </ErrorText>
                        </>
                    )}
                </Match>
                <Match when={!result.latest}>
                    <div
                        class={styles.placeholder}
                        style={placeholderStyle()}
                        data-diagram-placeholder=""
                    >
                        {slow() && <LoadingDots label="drawing diagram" />}
                    </div>
                </Match>
            </Switch>
        </div>
    )
}

export default Diagram
