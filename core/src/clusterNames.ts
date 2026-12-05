// core/src/clusterNames.ts
// The name the graph draws on each community, at every level of the hierarchy (community.ts).
//
// A name is the candidate that best DESCRIBES the community against the rest of the graph. The
// candidates are the graph's own words: every node (a note's title, a tag, and a title's main part
// before a subtitle) and every folder. Each candidate covers a set of nodes, its carriers: a node
// carries itself and every node that links to it (a tag carries every note it is on, a book note
// every quote that links to it), a folder carries the nodes inside it. A note that only links out
// carries nothing but itself, so a leaf never names the group around it. Against a community C the score is
//
//     F1 = 2 · |carriers ∩ C| / (|C| + |carriers|)
//
// the harmonic mean of how much of C the name covers and how much of the name sits inside C. It has
// no weights to tune: a tag on notes from every book covers a book's quote cluster but is mostly
// elsewhere, so the book's title, which covers the same notes and little else, outscores it.
//
// Names are also kept apart. Inside one level, no two communities share a name,
// and a community never shares a name with the coarser community holding it unless it is most of
// that community (more than half its nodes): zooming shows something new, and a group that only
// gained a few stragglers keeps its name. Each name goes where it scores highest, over every level
// at once, so a book's title names its own group and the broader group around it takes a broader
// word. A community of one node is named by that node.
//
// Pure: no I/O, no framework; the mobile backend runs it.

/** One node, in the order the caller indexes them. */
export type ClusterNameNode = { id: string; label: string; kind?: string; folder?: string }

/**
 * A graph node as naming reads it. A note's folder is the full folder its id names
 * (`school/MATH 53/hw 1` → `school/MATH 53`), not the graph's top-level `folder`, so a subfolder
 * can name a cluster. Pure.
 */
export function clusterNameNode(n: { id: string; label: string; kind?: string; folder?: string }): ClusterNameNode {
    const slash = n.id.lastIndexOf('/')
    const folder = n.kind === 'note' ? (slash > 0 ? n.id.slice(0, slash) : undefined) : n.folder
    return { id: n.id, label: n.label, ...(n.kind ? { kind: n.kind } : {}), ...(folder ? { folder } : {}) }
}

/** `source` identifies where a name comes from (a node or a folder): a title and its main part share one. */
type Candidate = { key: string; source: string; display: string; carriers: number }

// A title's main part: "Animal Liberation Now: The Definitive Classic Renewed" → "Animal Liberation
// Now". Only a colon or a spaced dash marks a subtitle; hyphenated words are not split.
const SUBTITLE = /\s*(?::|\s[-–—]\s)\s*/

export function mainTitle(label: string): string | undefined {
    const parts = label.split(SUBTITLE)
    const head = parts[0]?.trim()
    return parts.length > 1 && head && head.length < label.length ? head : undefined
}

/** Every folder that contains a node, as path prefixes: "a/b/c" → "a", "a/b", "a/b/c". */
function folderPrefixes(folder: string | undefined): string[] {
    if (!folder) return []
    const segs = folder.split('/').filter(Boolean)
    return segs.map((_, i) => segs.slice(0, i + 1).join('/'))
}

const lastSegment = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** The F1 score of a candidate carried by `inside` members of a community of `size`. Pure. */
export function nameScore(inside: number, size: number, carriers: number): number {
    return size + carriers === 0 ? 0 : (2 * inside) / (size + carriers)
}

/**
 * Name every community at every level.
 *
 * `nodes[i]` and `inbound[i]` (the deduplicated indices of the nodes that link to i) describe
 * node i; `levels` holds,
 * FINEST level first, each node's dense community id at that level, and `counts[l]` the number of
 * communities at level l. Returns `names[l][community]`. Deterministic: ties go to the shorter
 * name, then the alphabetically first.
 */
export function nameClusters(
    nodes: ClusterNameNode[],
    inbound: number[][],
    levels: Int32Array[],
    counts: number[],
): string[][] {
    const n = nodes.length

    // Global carrier counts, shared by every level.
    const folderCount = new Map<string, number>()
    for (const node of nodes)
        for (const p of folderPrefixes(node.folder))
            folderCount.set(p, (folderCount.get(p) ?? 0) + 1)
    const nodeCarriers = (j: number) => 1 + inbound[j].length
    // outbound[i]: the nodes i links to, i.e. the node candidates i carries.
    const outbound: number[][] = Array.from({ length: n }, () => [])
    for (let j = 0; j < n; j++) for (const i of inbound[j]) outbound[i].push(j)

    // Every community at every level, with its members, its candidates and the communities it sits
    // in and holds. Index = position in `all`; `at[l][c]` finds one.
    type Group = {
        level: number
        size: number
        parent: number // index in `all` of the coarser community holding it, or -1
        kids: number[] // indices of the finer communities it holds
        ranked: (Candidate & { score: number })[]
        name?: string
        source?: string
    }
    const all: Group[] = []
    const at: number[][] = []
    for (let l = 0; l < levels.length; l++) {
        const members: number[][] = Array.from({ length: counts[l] }, () => [])
        for (let i = 0; i < n; i++) members[levels[l][i]].push(i)
        at.push(
            members.map(ms => {
                all.push({
                    level: l,
                    size: ms.length,
                    parent: -1,
                    kids: [],
                    ranked: ms.length === 1 ? [] : rankCandidates(ms, nodes, outbound, nodeCarriers, folderCount),
                    ...(ms.length === 1 ? { name: nodes[ms[0]].label, source: `n:${ms[0]}` } : {}),
                })
                return all.length - 1
            }),
        )
    }
    for (let l = 0; l + 1 < levels.length; l++) {
        const seen = new Set<number>()
        for (let i = 0; i < n; i++) {
            const c = levels[l][i]
            if (seen.has(c)) continue
            seen.add(c)
            const g = at[l][c]
            const p = at[l + 1][levels[l + 1][i]]
            all[g].parent = p
            all[p].kids.push(g)
        }
    }

    // Names taken per level, by their words and by their source.
    const used: Set<string>[] = levels.map(() => new Set())
    const claim = (g: number, name: string, source: string) => {
        all[g].name = name
        all[g].source = source
        used[all[g].level].add(name.toLowerCase())
        used[all[g].level].add(source)
    }
    for (let g = 0; g < all.length; g++) if (all[g].name) claim(g, all[g].name!, all[g].source!)
    const same = (g: number, name: string, source: string) =>
        all[g].name !== undefined && (all[g].name!.toLowerCase() === name.toLowerCase() || all[g].source === source)
    // Two nested communities are the same group when each step between them keeps more than half of
    // the larger one's nodes; only the same group may share a name with a community above or below.
    const clashes = (g: number, name: string, source: string): boolean => {
        if (used[all[g].level].has(name.toLowerCase()) || used[all[g].level].has(source)) return true
        let sameGroup = true
        for (let c = g, a = all[g].parent; a >= 0; c = a, a = all[a].parent) {
            if (all[c].size * 2 <= all[a].size) sameGroup = false
            if (!sameGroup && same(a, name, source)) return true
        }
        const below = (h: number, sameAbove: boolean): boolean =>
            all[h].kids.some(k => {
                const sameGroup = sameAbove && all[k].size * 2 > all[h].size
                return (!sameGroup && same(k, name, source)) || below(k, sameGroup)
            })
        return below(g, true)
    }

    // Each name goes where it fits best: every (community, candidate) pair, highest score first.
    const offers: { g: number; r: number }[] = []
    for (let g = 0; g < all.length; g++) for (let r = 0; r < all[g].ranked.length; r++) offers.push({ g, r })
    offers.sort((a, b) => {
        const x = all[a.g].ranked[a.r],
            y = all[b.g].ranked[b.r]
        return y.score - x.score || all[b.g].size - all[a.g].size || a.g - b.g || a.r - b.r
    })
    for (const { g, r } of offers) {
        if (all[g].name !== undefined) continue
        const cand = all[g].ranked[r]
        if (!clashes(g, cand.display, cand.source)) claim(g, cand.display, cand.source)
    }
    // Every candidate clashed: the best one, shared.
    for (let g = 0; g < all.length; g++)
        if (all[g].name === undefined) claim(g, all[g].ranked[0].display, all[g].ranked[0].source)

    const names = at.map(row => row.map(g => all[g].name!))
    return names
}

/** The community's candidates, best first, each with its F1 score. Exported for tests. */
export function rankCandidates(
    ms: number[],
    nodes: ClusterNameNode[],
    outbound: number[][],
    nodeCarriers: (j: number) => number,
    folderCount: Map<string, number>,
): (Candidate & { score: number })[] {
    const inside = new Map<string, number>()
    const cand = new Map<string, Candidate>()
    const bump = (key: string, make: () => Candidate) => {
        inside.set(key, (inside.get(key) ?? 0) + 1)
        if (!cand.has(key)) cand.set(key, make())
    }
    const nodeCandidate = (j: number) => {
        bump(`n:${j}`, () => ({ key: `n:${j}`, source: `n:${j}`, display: nodes[j].label, carriers: nodeCarriers(j) }))
        const main = nodes[j].kind === 'tag' ? undefined : mainTitle(nodes[j].label)
        if (main) bump(`m:${j}`, () => ({ key: `m:${j}`, source: `n:${j}`, display: main, carriers: nodeCarriers(j) }))
    }
    for (const i of ms) {
        nodeCandidate(i)
        for (const j of outbound[i]) nodeCandidate(j)
        for (const p of folderPrefixes(nodes[i].folder))
            bump(`f:${p}`, () => ({ key: `f:${p}`, source: `f:${p}`, display: lastSegment(p), carriers: folderCount.get(p)! }))
    }
    return [...cand.values()]
        .map(c => ({ ...c, score: nameScore(inside.get(c.key)!, ms.length, c.carriers) }))
        .sort(
            (a, b) =>
                b.score - a.score ||
                a.display.length - b.display.length ||
                (a.display < b.display ? -1 : a.display > b.display ? 1 : 0),
        )
}
