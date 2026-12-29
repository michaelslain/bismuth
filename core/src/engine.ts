import { buildVaultGraph, resolveLinkTarget } from './vault'
import { buildMemoryGraph } from './memory'
import { mergeGraphs, type GraphData, type GraphEdge } from './graph'
import { detailTargets, detectCommunityHierarchy } from './community'
import { clusterNameNode } from './clusterNames'
import { getFileAccess } from './fileAccess'
import { parseSettingsText } from './settingsSerialize'
import { excludeFromGraph, graphExcludeFrom } from './graphExclude'

/** The vault's `graph.exclude` list, read through FileAccess so the mobile path can run it. A
 *  missing or unreadable `.settings` is an empty list. */
export async function readGraphExclude(vaultDir: string): Promise<string[]> {
    try {
        const raw = await (
            await getFileAccess()
        ).readNote(vaultDir, '.settings')
        return graphExcludeFrom(parseSettingsText(raw).data)
    } catch {
        return []
    }
}

/**
 * Stamp `community` / `communityLabel` / `communityPath` / `communityPathLabels` onto each node from
 * the structural edge set. Uses only edges whose endpoints are both present (the same set used for
 * layout/degree). Mutates and returns `g`.
 *
 * The path holds one level per stop of the graph's detail slider (community.ts `detailTargets`),
 * from a few broad groups to many small ones. `community`/`communityLabel` are the FINEST level.
 *
 * Below `MIN_NODES_FOR_CLUSTERING`, skips detection entirely and leaves nodes unstamped: at that
 * size Louvain only ever finds a handful of near-empty groups, so the grouping is visual noise
 * rather than a useful organization of the graph.
 */
export const MIN_NODES_FOR_CLUSTERING = 30

export function stampCommunities(g: GraphData): GraphData {
    if (g.nodes.length < MIN_NODES_FOR_CLUSTERING) return g
    const present = new Set(g.nodes.map(n => n.id))
    const structural = g.edges.filter(
        e => present.has(e.from) && present.has(e.to),
    )
    const linked = new Set(
        structural.flatMap(e => (e.from === e.to ? [] : [e.from, e.to])),
    )
    const assignments = detectCommunityHierarchy(
        // label, kind and folder are what a community's name is chosen from (clusterNames.ts).
        g.nodes.map(clusterNameNode),
        structural.map(e => ({ from: e.from, to: e.to })),
        { targets: detailTargets(linked.size) },
    )
    for (const n of g.nodes) {
        const a = assignments.get(n.id)
        if (a) {
            n.community = a.community
            n.communityLabel = a.label
            n.communityPath = a.path
            n.communityPathLabels = a.labels
        }
    }
    return g
}

/**
 * The knowledge graph: the vault's notes and tags, plus the 3rd brain's memory notes and their
 * `about` edges when `memoryDir` is given. Notes named in `graph.exclude` are dropped before
 * communities are stamped, so they shape neither clusters nor layout; `opts.exclude` overrides the
 * list read from the vault's `.settings`.
 */
export async function buildGraph(
    vaultDir: string,
    memoryDir?: string,
    opts: { exclude?: string[] } = {},
): Promise<GraphData> {
    const exclude = opts.exclude ?? (await readGraphExclude(vaultDir))
    const {
        graph: vault,
        byBase: vaultByBase,
        byPath: vaultByPath,
    } = await buildVaultGraph(vaultDir)
    if (!memoryDir) return stampCommunities(excludeFromGraph(vault, exclude))

    const memory = await buildMemoryGraph(memoryDir)
    const about: GraphEdge[] = []
    for (const [rid, targets] of memory.links) {
        for (const t of targets) {
            // Resolve memory→vault "about" links by full path first, then basename, so a
            // path-qualified [[folder/Note]] reference in a memory note still links across.
            // `rid` is the memory note's full relative id, so subfolder notes reconstruct
            // their real `mem:` node id (a basename key produced dangling edges).
            const toId = resolveLinkTarget(t, vaultByBase, vaultByPath)
            if (toId)
                about.push({ from: `mem:${rid}`, to: toId, kind: 'about' })
        }
    }
    const merged = mergeGraphs([
        vault,
        { nodes: memory.nodes, edges: [...memory.edges, ...about] },
    ])
    return stampCommunities(excludeFromGraph(merged, exclude))
}
