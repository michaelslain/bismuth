// core/src/clusterNamesAi.ts
// Ai-written cluster names, the `graph.clusterNames: ai` setting. The chat provider reads each
// cluster's note titles and writes a short name for it. A name is stored under the cluster's
// membership (its sorted node ids), so it stays until the cluster's notes change and a rebuilt graph
// with the same clusters reuses it without asking again. Until a cluster has one, it keeps the
// computed name (clusterNames.ts).
//
// Only the titles of notes the vault lets ai read are sent: never a tag, never the computed name
// (either can name a hidden note), never a note's text.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { aiEngine, engineBackend, packTurns, textBudget, turnOn, type AiDeps } from './aiTurn'
import { bismuthHome, vaultCacheKey } from './bismuthHome'
import { linesOf, runHeadlessTurn } from './chatProviders/headlessTurn'
import type { GraphData, GraphNode } from './graph'
import { TURN_CHARS, TURN_NOTES } from './noteSummaries'

/** Membership key → ai-written name. */
export type AiClusterNames = Record<string, string>

const clusterNamesFile = (vault: string, home: (...p: string[]) => string = bismuthHome): string =>
    home('cache', 'cluster-names', `${vaultCacheKey(vault)}.json`)

export async function loadAiClusterNames(vault: string, file = clusterNamesFile(vault)): Promise<AiClusterNames> {
    try {
        const raw = JSON.parse(await readFile(file, 'utf8'))
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as AiClusterNames) : {}
    } catch {
        return {}
    }
}

async function saveAiClusterNames(file: string, names: AiClusterNames): Promise<void> {
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(names))
    await rename(tmp, file)
}

/** A cluster's identity: its sorted node ids. Pure. */
export function membershipKey(ids: string[]): string {
    return createHash('sha1').update([...ids].sort().join('\n')).digest('hex')
}

export type GraphCluster = { level: number; key: string; name: string; members: GraphNode[] }

/** Every cluster of two or more nodes at every level, from the stamped community paths. Pure. */
export function graphClusters(g: GraphData): GraphCluster[] {
    const byLevel = new Map<string, { level: number; name: string; members: GraphNode[] }>()
    for (const n of g.nodes) {
        const path = n.communityPath
        const labels = n.communityPathLabels
        if (!path || !labels) continue
        path.forEach((c, level) => {
            const k = `${level}:${c}`
            let e = byLevel.get(k)
            if (!e) byLevel.set(k, (e = { level, name: labels[level], members: [] }))
            e.members.push(n)
        })
    }
    return [...byLevel.values()]
        .filter(e => e.members.length > 1)
        .map(e => ({ ...e, key: membershipKey(e.members.map(m => m.id)) }))
}

/** Put each stored ai name on its cluster, in place. Returns how many clusters it named. */
export function applyAiClusterNames(g: GraphData, names: AiClusterNames): number {
    let applied = 0
    for (const c of graphClusters(g)) {
        const name = names[c.key]
        if (!name) continue
        applied++
        const finest = c.level === (c.members[0].communityPath?.length ?? 0) - 1
        for (const m of c.members) {
            m.communityPathLabels![c.level] = name
            if (finest) m.communityLabel = name
        }
    }
    return applied
}

/** The clusters still without an ai name. Pure. */
export function unnamedClusters(g: GraphData, names: AiClusterNames): GraphCluster[] {
    return graphClusters(g).filter(c => !names[c.key])
}

type PromptCluster = { id: string; titles: string[]; size: number }

const renderCluster = (c: { id: string; titles: string[] }) => [`## cluster ${c.id}`, ...c.titles.map(t => `- ${t}`), '', ''].join('\n')

function buildClusterNamesPrompt(clusters: { id: string; titles: string[] }[]): string {
    return [
        'Each group below is a cluster of notes from one knowledge vault, listed by their titles.',
        'Name each cluster for what its notes have in common: one to three words, at most 20',
        'characters, in the language of the titles. Plain words only: no quotes, no "#", no',
        'numbering, no words like "notes" or "cluster".',
        '',
        'Reply with one JSON object per line and nothing else:',
        '{"id": "<the cluster id>", "name": "<the name>"}',
        '',
        clusters.map(renderCluster).join(''),
    ].join('\n')
}

/** The names the reply gives, by cluster id; a malformed line is skipped. Pure. */
export function parseClusterNamesReply(reply: string): Map<string, string> {
    const out = new Map<string, string>()
    for (const line of reply.split('\n')) {
        const t = line.trim()
        if (!t.startsWith('{')) continue
        try {
            const o = JSON.parse(t) as { id?: unknown; name?: unknown }
            if (typeof o.id !== 'string' || typeof o.name !== 'string') continue
            const name = o.name.replace(/["#]/g, '').replace(/\s+/g, ' ').trim()
            if (name) out.set(o.id, name)
        } catch {
            // not a JSON line
        }
    }
    return out
}

export type NameClustersOpts = {
    vault: string
    graph: GraphData
    chatProvider: unknown
    /** Whether ai may read this node's title: the vault's ai visibility. */
    allowed: (node: GraphNode) => boolean
    model?: string
    /** Name at most this many clusters, biggest first. */
    limit?: number
    file?: string
    onProgress?: (p: { done: number; total: number }) => void
}

export type NameClustersResult = { named: number; failed: number; unchanged: number; skipped: number; backend: string }

/**
 * Ask the chat provider for every cluster without a stored name, store the answers, and drop
 * stored names whose cluster no longer exists. A cluster with no title ai may read is skipped.
 */
export async function nameClustersWithAi(
    o: NameClustersOpts,
    deps: AiDeps = {},
): Promise<NameClustersResult> {
    const backend = engineBackend(o, deps)
    const file = o.file ?? clusterNamesFile(o.vault)
    const stored = await loadAiClusterNames(o.vault, file)
    const clusters = graphClusters(o.graph)
    const live = new Set(clusters.map(c => c.key))
    const names: AiClusterNames = Object.fromEntries(Object.entries(stored).filter(([k]) => live.has(k)))

    const inbound = new Map<string, number>()
    for (const e of o.graph.edges) inbound.set(e.to, (inbound.get(e.to) ?? 0) + 1)
    const unnamed: { key: string; size: number; titles: string[] }[] = []
    let skipped = 0
    let unchanged = 0
    const seen = new Set<string>()
    for (const c of clusters) {
        if (seen.has(c.key)) continue
        seen.add(c.key)
        if (names[c.key]) {
            unchanged++
            continue
        }
        // Most-linked notes first: when a big cluster's titles are cut to its share, the hubs stay.
        const titles = c.members
            .filter(m => m.kind !== 'tag' && o.allowed(m))
            .sort((x, y) => (inbound.get(y.id) ?? 0) - (inbound.get(x.id) ?? 0) || (x.label < y.label ? -1 : 1))
            .map(m => m.label)
        if (!titles.length) {
            skipped++
            continue
        }
        unnamed.push({ key: c.key, size: c.members.length, titles })
    }
    // Nothing to ask: a local model is not loaded to find that out.
    if (!unnamed.length || o.limit === 0) {
        await saveAiClusterNames(file, names)
        return { named: 0, failed: 0, unchanged, skipped, backend }
    }
    const engine = await aiEngine(o, deps)
    const budget = textBudget(engine, TURN_CHARS, buildClusterNamesPrompt([]))
    // One cluster never takes more than its share of a turn.
    const share = Math.floor(budget.max / TURN_NOTES)
    const todo = unnamed.map(({ key, size: members, titles }): PromptCluster => {
        const kept: string[] = []
        let len = 0
        for (const t of titles) {
            const size = budget.size(`- ${t}\n`)
            // the first title always goes: a cluster is never asked about with none
            if (kept.length && len + size > share) break
            kept.push(t)
            len += size
        }
        return { id: key.slice(0, 12), titles: kept, size: members }
    })
    const keyOf = new Map(clusters.map(c => [c.key.slice(0, 12), c.key]))

    // Biggest clusters first: they are the names a zoomed-out graph shows.
    todo.sort((a, b) => b.size - a.size || (a.id < b.id ? -1 : 1))
    if (o.limit !== undefined) todo.splice(o.limit)
    const run = linesOf(deps.runTurn ?? runHeadlessTurn)
    const turns = packTurns(todo, budget, TURN_NOTES, renderCluster)
    let named = 0
    let failed = 0
    let done = 0
    const dir = await mkdtemp(join(tmpdir(), 'bismuth-cluster-names-'))
    try {
        let next = 0
        const worker = async () => {
            while (next < turns.length) {
                const turn = turns[next++]
                try {
                    const reply = await run({
                        ...turnOn(engine, o.vault),
                        cwd: dir,
                        text: buildClusterNamesPrompt(turn),
                    })
                    const got = parseClusterNamesReply(reply)
                    for (const c of turn) {
                        const name = got.get(c.id)
                        if (name) {
                            names[keyOf.get(c.id)!] = name
                            named++
                        } else failed++
                    }
                } catch {
                    failed += turn.length
                }
                done += turn.length
                o.onProgress?.({ done, total: todo.length })
            }
        }
        await Promise.all(Array.from({ length: Math.min(engine.atOnce, turns.length) }, worker))
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
    await saveAiClusterNames(file, names)
    return { named, failed, unchanged, skipped, backend: engine.backend }
}
