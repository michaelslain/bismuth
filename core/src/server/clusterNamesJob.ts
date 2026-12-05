// core/src/server/clusterNamesJob.ts
// The server's side of `graph.clusterNames: ai`. Every graph build puts the stored ai names on its
// clusters; when some cluster has none yet, one background run names them and the graph is rebuilt
// (`onNamed`) so open graphs pick the names up. A cluster whose run failed is not asked again until
// the server restarts or its notes change, so a missing backend never loops.
import type { GraphData, GraphNode } from '../graph'
import { readSettings } from '../settings'
import { buildDenyPaths, isDeniedPath } from '../visibility'
import { agentDenyEntries, graphContentPath } from '../visibilityFilter'
import {
    applyAiClusterNames,
    loadAiClusterNames,
    nameClustersWithAi,
    unnamedClusters,
} from '../clusterNamesAi'

export type ClusterNamesSettings = { mode: 'computed' | 'ai'; chatProvider: unknown }

export async function readClusterNamesSettings(vault: string): Promise<ClusterNamesSettings> {
    const data = (await readSettings(vault))?.data as
        | { graph?: { clusterNames?: unknown }; chat?: { provider?: unknown } }
        | undefined
    return { mode: data?.graph?.clusterNames === 'ai' ? 'ai' : 'computed', chatProvider: data?.chat?.provider }
}

/** Whether ai may read a node's title: hidden from agents or from ai chat means no. */
export async function aiTitleAllowed(vault: string): Promise<(node: GraphNode) => boolean> {
    const deny = [...(await agentDenyEntries(vault)), ...(await buildDenyPaths(vault, 'chat'))]
    return node => {
        const path = graphContentPath(node)
        return path !== null && !isDeniedPath(deny, path)
    }
}

export function createClusterNamesJob(deps: {
    vault: string
    onNamed: () => void
    settings?: () => Promise<ClusterNamesSettings>
    name?: typeof nameClustersWithAi
    allowed?: () => Promise<(node: GraphNode) => boolean>
}) {
    const settings = deps.settings ?? (() => readClusterNamesSettings(deps.vault))
    const name = deps.name ?? nameClustersWithAi
    const allowed = deps.allowed ?? (() => aiTitleAllowed(deps.vault))
    const attempted = new Set<string>()
    let running: Promise<void> | null = null

    return {
        /** The current run, for tests and shutdown; null when idle. */
        get running() {
            return running
        },
        /** Apply stored ai names to `graph` in place, and start a run for clusters without one. */
        async apply(graph: GraphData): Promise<void> {
            const s = await settings()
            if (s.mode !== 'ai') return
            const stored = await loadAiClusterNames(deps.vault)
            applyAiClusterNames(graph, stored)
            if (running) return
            const fresh = unnamedClusters(graph, stored).filter(c => !attempted.has(c.key))
            if (!fresh.length) return
            for (const c of fresh) attempted.add(c.key)
            running = (async () => {
                try {
                    const r = await name({
                        vault: deps.vault,
                        graph,
                        chatProvider: s.chatProvider,
                        allowed: await allowed(),
                    })
                    if (r.named) deps.onNamed()
                } catch {
                    // no backend, or it failed: the computed names stay
                } finally {
                    running = null
                }
            })()
        },
    }
}
