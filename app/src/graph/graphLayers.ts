// app/src/graph/graphLayers.ts
// The graph's transient per-window display choices — [clusters], the few-to-many detail slider and
// the 2D/3D dimension. Module-level signals, so every graph in the window shares one value
// (the sidebar's mini graph keeps clusters of its own), seeded from localStorage so they survive a reload WITHOUT writing .settings
// (toggling the dimension once rewrote settings.yaml canonically, which reloaded an open settings
// buffer and scrolled it to the top). The gradient (GraphAtmosphere's bloom + vignette) is not one
// of these — it is the persisted `graph.gradient` setting, off by default.
import { createSignal } from 'solid-js'
import { readCache, writeCache } from '../viewCache'

const CLUSTERS_KEY = 'bismuth:graph:clusters'
const VIEW_MODE_KEY = 'bismuth:graph:viewMode'

/** On unless the stored value is exactly `false` — absent, unreadable or junk all mean the default. */
export function readStoredFlag(key: string): boolean {
    return readCache<unknown>(key) !== false
}

const [graphClusters, setClustersSignal] = createSignal(readStoredFlag(CLUSTERS_KEY))

export { graphClusters }

export function setGraphClusters(on: boolean): void {
    setClustersSignal(on)
    writeCache(CLUSTERS_KEY, on)
}

const MINI_CLUSTERS_KEY = 'bismuth:graph:miniClusters'

/** The mini graph's own [clusters]: it stays an overview while the full pane shows every note, or the reverse. */
const [miniClusters, setMiniSignal] = createSignal(readStoredFlag(MINI_CLUSTERS_KEY))

export { miniClusters }

export function setMiniClusters(on: boolean): void {
    setMiniSignal(on)
    writeCache(MINI_CLUSTERS_KEY, on)
}

const DETAIL_KEY = 'bismuth:graph:detail'

/** 0 (few groups) to 1 (many), a share of the slider's length rather than a stop's number: a vault gains
 *  stops as it grows. `none` is no groups at all, null the amount the graph picks itself. */
export type GraphDetail = number | 'none' | null

function readStoredDetail(): GraphDetail {
    const v = readCache<unknown>(DETAIL_KEY)
    if (v === 'none') return v
    return typeof v === 'number' && v >= 0 && v <= 1 ? v : null
}

/** Where the detail slider stands. */
const [graphDetail, setDetailSignal] = createSignal<GraphDetail>(readStoredDetail())

export { graphDetail }

export function setGraphDetail(at: GraphDetail): void {
    setDetailSignal(at)
    writeCache(DETAIL_KEY, at)
}

export type GraphViewMode = '2d' | '3d'

/** 2D unless the stored value is exactly '3d' — the LOD field (aggregate cluster entities,
 *  cursor-anchored zoom) ships for 2D; 3D keeps its non-LOD orbit behaviour one toggle away. */
function readStoredViewMode(): GraphViewMode {
    return readCache<unknown>(VIEW_MODE_KEY) === '3d' ? '3d' : '2d'
}

const [graphViewMode, setViewModeSignal] = createSignal<GraphViewMode>(
    readStoredViewMode(),
)

export { graphViewMode }

export function setGraphViewMode(m: GraphViewMode): void {
    setViewModeSignal(m)
    writeCache(VIEW_MODE_KEY, m)
}
