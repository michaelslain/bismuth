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

async function drawWith(
    spec: PlotSpec,
    inks: DiagramInks,
    layout: PlotLayout,
): Promise<{ svg: string; collides: boolean }> {
    const log = errorKeeper()
    const { spec: compiled } = compile(spec as unknown as Parameters<typeof compile>[0], {
        config: vegaConfig(inks, layout) as NonNullable<Parameters<typeof compile>[1]>['config'],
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
            svg: fluid(svg.replace(/<a [^>]*>|<\/a>/g, '')),
            collides: namesCollide(scene.root, space),
        }
    } finally {
        view.finalize()
    }
}

/** Names along the bottom read level when they fit, and are turned upright when they do not. */
export async function drawPlot(source: string, inks: DiagramInks): Promise<string> {
    const spec = readPlotSpec(source)
    const single = isSinglePlot(spec)
    const level = await drawWith(spec, inks, { level: true, single })
    if (!level.collides) return level.svg
    return (await drawWith(spec, inks, { level: false, single })).svg
}

/** An SVG whose clip paths and gradients have ids of their own: vega numbers them from zero in every
 *  drawing, so a second plot on the page would be clipped to the first one's box. */
export const scopePlot = (svg: string, serial: number): string =>
    svg.replace(/(\bid="|url\(#)((?:clip|gradient_?)\d+)/g, `$1bismuth-plot-${serial}-$2`)
