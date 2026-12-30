import { computeViewLayouts } from '../layout-cache'
import { shownItems } from '../server/agentFeeds'
import type { GraphData } from '../graph'
import type { DenyEntry, VisibilityChannel } from '../visibility'
import { filterGraph } from '../visibilityFilter'
import { ok, type Handler, type RouteContext } from './context'

export default function graphRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { denyEntriesForRequest, requestChannel, graphCache, cfg } = ctx
    /** The graph without the hidden notes, and without a cron or process node that names or quotes one. */
    const shownGraph = async (graph: GraphData, channel: VisibilityChannel, denied: DenyEntry[]): Promise<GraphData> => {
        const notes = filterGraph(graph, denied)
        const others = notes.nodes.filter(n => n.kind !== 'note' && n.kind !== 'memory' && n.kind !== 'tag')
        const shown = new Set((await shownItems(cfg.vault, channel, denied, others, n => n.id)).map(n => n.id))
        const dropped = new Set(others.filter(n => !shown.has(n.id)).map(n => n.id))
        if (!dropped.size) return notes
        const views = notes.views && Object.fromEntries(
            Object.entries(notes.views).map(([mode, layout]) => [mode, {
                pos3d: Object.fromEntries(Object.entries(layout.pos3d).filter(([id]) => !dropped.has(id))),
                pos2d: Object.fromEntries(Object.entries(layout.pos2d).filter(([id]) => !dropped.has(id))),
            }]),
        )
        return {
            ...notes,
            nodes: notes.nodes.filter(n => !dropped.has(n.id)),
            edges: notes.edges.filter(e => !dropped.has(e.from) && !dropped.has(e.to)),
            ...(views ? { views } : {}),
        }
    }
    return {
        'GET /graph': async (req, __) => {
            const graph = await graphCache.get()
            const channel = requestChannel(req)
            if (channel === 'owner') return ok(graph)
            return ok(await shownGraph(graph, channel, await denyEntriesForRequest(req)))
        },

        'GET /graph/views': async (req, __) => {
            // Compute (and cache) the 2nd/3rd-brain view layouts on demand. attachLayout omits
            // them from /graph until they exist (they're only needed when the user switches to a
            // brain mode), so the client fetches them here on that switch. Cheap on repeat once
            // cached; a later /graph then includes them too.
            const graph = await graphCache.get()
            const views = await computeViewLayouts(graph, cfg.vault)
            // Attach the computed views onto the cached graph object IN PLACE rather than
            // invalidating the cache. `graphCache.get()` returns the live cached reference, so
            // mutating `.views` makes a subsequent /graph include them too — without forcing the
            // next /graph to re-walk + re-read the whole vault. A genuine file change still calls
            // graphCache.invalidate() via applyDirty, rebuilding a fresh graph (whose views are
            // recomputed lazily on the next /graph/views), so this never serves stale layouts.
            graph.views = views
            const channel = requestChannel(req)
            if (channel === 'owner') return ok(views)
            // positions are keyed by node id, which names the note
            const shown = await shownGraph({ ...graph, views }, channel, await denyEntriesForRequest(req))
            return ok(shown.views)
        },
    }
}
