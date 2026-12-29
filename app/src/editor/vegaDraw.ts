// app/src/editor/vegaDraw.ts
//
// Draws a ```vega-lite source to raw SVG. Reached only through diagramRender.ts's dynamic import, so
// vega loads on the first plot and never at boot.
//
// A spec comes from a note or an AI reply, so it is drawn with nothing to reach: expressions are
// walked by vega-interpreter instead of compiled with `new Function` (which the packaged app's CSP
// blocks anyway), and the loader refuses every address, so no data, image or link is fetched.
import { compile } from 'vega-lite'
import { loader, parse, View, type LoggerInterface } from 'vega'
import { expressionInterpreter } from 'vega-interpreter'
import type { DiagramInks } from './diagramInks'
import { fillPlotData, hasPlotMath, noBase, plotBases, type PlotRows } from './plotData'
import { vegaConfig, type PlotLayout } from './vegaTheme'
import { isSinglePlot, readPlotSpec, type PlotSpec } from './vegaSpec'

const refuse = async (): Promise<never> => {
    throw new Error('addresses are not loaded')
}
// `sanitize` answers with no address rather than refusing, and drawPlot drops the empty links it
// leaves: one would reload the app when clicked.
const sealedLoader = Object.assign(loader(), {
    load: refuse,
    http: refuse,
    file: refuse,
    sanitize: async () => ({ href: '' }),
})

/** Keeps the first error: vega logs a failed expression or transform and draws an empty plot. */
function errorKeeper(): LoggerInterface & { first: () => unknown } {
    let first: unknown
    const log = {
        level: () => log,
        error: (...args: unknown[]) => {
            first ??= args.find(a => a instanceof Error) ?? args.join(' ')
            return log
        },
        warn: () => log,
        info: () => log,
        debug: () => log,
        first: () => first,
    }
    return log as unknown as LoggerInterface & { first: () => unknown }
}

/** Let the SVG fill its column up to its natural width, the sizing Diagram.tsx reads. */
const fluid = (svg: string): string =>
    svg.replace(/^<svg([^>]*?) width="([\d.]+)" height="[\d.]+"/, '<svg$1 width="100%" style="max-width: $2px"')

type SceneNode = {
    role?: string
    name?: string
    x?: number
    y?: number
    datum?: { key?: unknown }
    items?: SceneNode[]
    bounds?: { clone: () => { expand: (d: number) => { intersects: (b: unknown) => boolean } } }
}

/** Whether two neighbouring names on one axis touch, or sit closer than a space apart. */
function namesCollide(node: SceneNode, gap: number): boolean {
    const items = node.items ?? []
    if (node.role === 'axis-label')
        return items.some((item, n) => {
            const next = items[n + 1]?.bounds
            return !!next && !!item.bounds?.clone().expand(gap).intersects(next)
        })
    return items.some(item => namesCollide(item, gap))
}

/** The config for a plot with math in its text. Vega measures the TeX source, not the set math,
 *  which is drawn over it later (plotMath.ts) and stands taller: the title nearest an edge or an
 *  axis needs more room, and a label cut short with `…` would lose its closing `$`. */
function withMathRoom(config: Record<string, unknown>, inks: DiagramInks): Record<string, unknown> {
    const size = parseFloat(inks.fontSize)
    const room = Math.ceil(size * 0.7)
    const { padding, axis, legend, title } = config as Record<string, Record<string, number>>
    return {
        ...config,
        padding: { left: room, top: room, right: room, bottom: padding!.bottom! + room },
        axis: { ...axis, titlePadding: axis!.titlePadding! + room, labelLimit: 0, titleLimit: 0 },
        legend: { ...legend, labelLimit: 0, titleLimit: 0 },
        title: { ...title, limit: 0 },
    }
}

async function drawWith(
    spec: PlotSpec,
    inks: DiagramInks,
    layout: PlotLayout,
): Promise<{ svg: string; collides: boolean; drawn: View }> {
    const log = errorKeeper()
    const config = vegaConfig(inks, layout)
    const { spec: compiled } = compile(spec as unknown as Parameters<typeof compile>[0], {
        config: (hasPlotMath(spec) ? withMathRoom(config, inks) : config) as NonNullable<
            Parameters<typeof compile>[1]
        >['config'],
        logger: log,
    })
    const view = new View(parse(compiled, undefined, { ast: true }), {
        expr: expressionInterpreter,
        loader: sealedLoader,
        logger: log,
        renderer: 'none',
    })
    try {
        const svg = await view.toSVG()
        const failed = log.first()
        if (failed) throw failed
        const scene = view.scenegraph() as unknown as { root: SceneNode }
        const space = parseFloat(inks.fontSize) / 2
        return {
            svg: svg.replace(/<a [^>]*>|<\/a>/g, ''),
            collides: namesCollide(scene.root, space),
            drawn: view,
        }
    } finally {
        view.finalize()
    }
}

/** Names along the bottom read level when they fit, and are turned upright when they do not.
 *  `rows` holds what each base the spec names yields; the caller reads them. */
export async function drawPlot(source: string, inks: DiagramInks, rows?: PlotRows): Promise<string> {
    const read = readPlotSpec(source)
    const spec = plotBases(read).length
        ? fillPlotData(read, ref => {
              if (!rows || !Object.hasOwn(rows, ref)) throw new Error(noBase(ref))
              return rows[ref]!
          })
        : read
    const single = isSinglePlot(spec)
    const level = await drawWith(spec, inks, { level: true, single })
    if (!level.collides) return fluid(level.svg)
    return fluid((await drawWith(spec, inks, { level: false, single })).svg)
}

/** Where one bucket of a chart drew, in the SVG's own pixels: its point's centre, `y` NaN when it has no value. */
export type ChartMark = { key: string; x: number; y: number }

/** A chart as drawn: its SVG, each mark of the named layer, and the box the axes enclose. */
export type DrawnChart = {
    svg: string
    marks: ChartMark[]
    plot: { x: number; y: number; w: number; h: number }
}

/** The marks named `name` under `node`, placed from the corner of the outermost group. */
function placedMarks(node: SceneNode, name: string, x = 0, y = 0): ChartMark[] {
    return (node.items ?? []).flatMap(item => {
        const [ix, iy] = [x + (item.x ?? 0), y + (item.y ?? 0)]
        if (node.name === name)
            return [{ key: String(item.datum?.key), x: ix, y: y + (item.y ?? NaN) }]
        return placedMarks(item, name, ix, iy)
    })
}

/** Draw a spec the app wrote (bases/chartSpec.ts), and say where each mark of its layer `name` is, so
 *  a pointer can find it. */
export async function drawChart(spec: PlotSpec, name: string, inks: DiagramInks): Promise<DrawnChart> {
    const single = isSinglePlot(spec)
    let { svg, collides, drawn } = await drawWith(spec, inks, { level: true, single })
    if (collides) ({ svg, drawn } = await drawWith(spec, inks, { level: false, single }))
    const pad = drawn.padding() as { left: number; top: number }
    const origin = (drawn as unknown as { origin(): [number, number] }).origin()
    const [x, y] = [pad.left + origin[0], pad.top + origin[1]]
    const scene = drawn.scenegraph() as unknown as { root: SceneNode }
    return {
        svg,
        marks: placedMarks(scene.root, `${name}_marks`, x, y),
        plot: { x, y, w: drawn.width(), h: drawn.height() },
    }
}

/** An SVG whose clip paths and gradients have ids of their own: vega numbers them from zero in every
 *  drawing, so a second plot on the page would be clipped to the first one's box. */
export const scopePlot = (svg: string, serial: number): string =>
    svg.replace(/(\bid="|url\(#)((?:clip|gradient_?)\d+)/g, `$1bismuth-plot-${serial}-$2`)
