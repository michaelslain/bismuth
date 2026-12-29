// The groups of the graph, nested: which group a person has gone into, and what is shown there. A
// node carries one group per detail level, broadest first (`communityPath`, core/src/community.ts),
// and each level lies inside the one before it, so going into a group and splitting it again is only
// a matter of reading a later level.
import type { GraphData, GraphEdge, GraphNode } from '../../../core/src/graph'

/** Fewer notes than this is not a group: they are gathered with the loose ones. */
export const MIN_GROUP = 3
/** A group of this many notes or fewer shows the notes themselves. */
export const NOTES_MAX = 40
/** Going into a group splits it at the first level that gives this many smaller ones. */
const WANTED_GROUPS = 4
/** More groups than this are not boxes of their own: they are listed inside the broader ones. */
const BOXES_MAX = 14
const BOXES_MIN = 4
/** Screen for one box, its lines and the room around it, px. */
const BOX_AREA = 50_000

/** How many boxes a pane has room for. */
export const boxesFor = (width: number, height: number) =>
    Math.max(BOXES_MIN, Math.min(BOXES_MAX, Math.round((width * height) / BOX_AREA)))
/** `Step.shown` for a group whose notes are shown with no smaller groups. */
export const ALONE = -1
/** A pick of `auto` inside a group: it divides as it does on its own, whatever the slider says outside it. */
export const OWN_PICK = -2

export const LOOSE_NAME = 'loose notes'

/** One group gone into. It is named by its best linked note rather than by its number, which a
 *  rebuilt graph hands out again. `hub: null` is the notes that are in no group at that level. */
export type Step = { level: number; hub: string | null; /** The level picked inside it. */ shown?: number }

export type NoteGroup = {
    key: string
    name: string
    hub: string | null
    /** Best linked first. */
    nodes: GraphNode[]
    /** The middle of its notes on the 2D layout. */
    x: number
    y: number
}

export type GroupLink = { a: string; b: string; count: number }

export type NestView = {
    /** The steps that still exist. */
    steps: Step[]
    nodes: GraphNode[]
    /** The detail level shown. */
    level: number
    /** The boxes. Null when the notes themselves are shown. */
    groups: NoteGroup[] | null
    /** The level the boxes are at: `level`, or a broader one when that has too many. */
    boxLevel: number
}

export type Nest = {
    levels: number
    degree: Map<string, number>
    byId: Map<string, GraphNode>
    /** Every node, best linked first. */
    nodes: GraphNode[]
}

export function buildNest(g: Pick<GraphData, 'nodes' | 'edges'>): Nest {
    const degree = new Map<string, number>()
    for (const e of g.edges) {
        degree.set(e.from, (degree.get(e.from) ?? 0) + 1)
        degree.set(e.to, (degree.get(e.to) ?? 0) + 1)
    }
    const deg = (n: GraphNode) => degree.get(n.id) ?? 0
    return {
        levels: g.nodes.reduce((m, n) => Math.max(m, n.communityPath?.length ?? 0), 0),
        degree,
        byId: new Map(g.nodes.map(n => [n.id, n])),
        nodes: [...g.nodes].sort((a, b) => deg(b) - deg(a) || (a.id < b.id ? -1 : 1)),
    }
}

const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1] ?? 0
const at = (n: GraphNode, axis: 0 | 1) => n.position2d?.[axis] ?? n.position?.[axis] ?? 0

/** The groups of `nodes` at one level, biggest first, then the notes left over. */
export function groupsAt(nodes: GraphNode[], level: number): NoteGroup[] {
    const byGroup = new Map<number, GraphNode[]>()
    const loose: GraphNode[] = []
    for (const n of nodes) {
        const id = n.communityPath?.[level]
        if (id === undefined) loose.push(n)
        else if (byGroup.has(id)) byGroup.get(id)!.push(n)
        else byGroup.set(id, [n])
    }
    const make = (key: string, name: string, hub: string | null, members: GraphNode[]): NoteGroup => ({
        key,
        name,
        hub,
        nodes: members,
        x: median(members.map(n => at(n, 0))),
        y: median(members.map(n => at(n, 1))),
    })
    const groups: NoteGroup[] = []
    for (const [id, members] of byGroup) {
        if (members.length < MIN_GROUP) loose.push(...members)
        else groups.push(make(`${level}:${id}`, members[0]!.communityPathLabels?.[level] ?? members[0]!.label, members[0]!.id, members))
    }
    groups.sort((a, b) => b.nodes.length - a.nodes.length || (a.key < b.key ? -1 : 1))
    if (groups.length && loose.length) groups.push(make(`${level}:loose`, LOOSE_NAME, null, loose))
    return groups
}

/** The groups drawn side by side: the `most` biggest, with the notes of the rest gathered with the loose ones. A vault
 *  of many small islands has hundreds that no level joins. */
function boxesAt(nodes: GraphNode[], level: number, most: number): NoteGroup[] {
    const groups = groupsAt(nodes, level)
    const own = named(groups)
    if (own.length <= most) return groups
    const kept = own.slice(0, most)
    const inside = new Set(kept.flatMap(g => g.nodes.map(n => n.id)))
    const rest = nodes.filter(n => !inside.has(n.id))
    return [...kept, { key: `${level}:loose`, name: LOOSE_NAME, hub: null, nodes: rest, x: median(rest.map(n => at(n, 0))), y: median(rest.map(n => at(n, 1))) }]
}

/** Without the loose notes. */
export const named = (groups: NoteGroup[]) => groups.filter(g => g.hub !== null)

const countAt = (nodes: GraphNode[], level: number) => named(groupsAt(nodes, level)).length

/** The level a group is split at: the first after `after` with enough groups, else the one with most. */
function splitLevel(nest: Nest, nodes: GraphNode[], after: number): number {
    let best = Math.min(nest.levels - 1, after + 1)
    let most = 0
    for (let level = after + 1; level < nest.levels; level++) {
        const count = countAt(nodes, level)
        if (count >= WANTED_GROUPS) return level
        if (count > most) ((most = count), (best = level))
    }
    return Math.max(0, best)
}

/** The level the graph picks itself: the one closest to `wanted` groups. */
export function autoLevel(nest: Nest, wanted: number): number {
    let best = 0
    let off = Infinity
    for (let level = 0; level < nest.levels; level++) {
        const d = Math.abs(Math.log(Math.max(1, countAt(nest.nodes, level)) / wanted))
        if (d < off) ((off = d), (best = level))
    }
    return best
}

/** The level the slider's place stands for: `detail` 0 (few groups) to 1 (many), null the graph's own pick. */
export const levelFor = (nest: Nest, detail: number | null, wanted: number): number =>
    detail === null ? autoLevel(nest, wanted) : grouping(nest, Math.round(detail * Math.max(0, nest.levels - 1)))

/** The level, or the first finer one that makes more than one group. */
function grouping(nest: Nest, level: number): number {
    for (let at = level; at < nest.levels; at++) if (countAt(nest.nodes, at) > 1) return at
    return level
}

/** The most groups the little graph can name, and what the notes are coloured by with no boxes around them:
 *  few enough that each keeps a colour and a name of its own. */
export const SMALL_GROUPS = 9

/** The little graph's level: the slider's, or the finest broader one it has room for. */
export function smallLevel(nest: Nest, level: number): number {
    let at = level
    while (at > 0 && countAt(nest.nodes, at) > SMALL_GROUPS) at--
    return at
}

/** The notes of the group `step` names among `nodes`, or null when it is gone. */
function membersOf(nest: Nest, nodes: GraphNode[], step: Step, most: number): GraphNode[] | null {
    if (step.hub === null) return boxesAt(nodes, step.level, most).find(g => g.hub === null)?.nodes ?? null
    const id = nest.byId.get(step.hub)?.communityPath?.[step.level]
    if (id === undefined) return null
    const members = nodes.filter(n => n.communityPath?.[step.level] === id)
    return members.length < MIN_GROUP ? null : members
}

/** What is on screen after going through `steps`, with `top` the level shown at the very top and room for
 *  `most` boxes. */
export function viewOf(nest: Nest, steps: Step[], top: number, most = BOXES_MAX): NestView {
    let nodes = nest.nodes
    const kept: Step[] = []
    for (const step of steps) {
        const inner = membersOf(nest, nodes, step, most)
        if (!inner) break
        nodes = inner
        kept.push(step)
    }
    const last = kept.at(-1)
    const after = last?.level ?? -1
    const wanted = last ? (last.shown ?? splitLevel(nest, nodes, after)) : top
    const level = Math.min(nest.levels - 1, Math.max(after + 1, wanted, 0))
    const split = last?.hub !== null && last?.shown !== ALONE && nest.levels > 0 && (nodes.length > NOTES_MAX || last?.shown !== undefined) && after < nest.levels - 1
    const groups = split ? groupsAt(nodes, level) : []
    const count = named(groups).length
    let boxLevel = Math.max(0, level)
    let boxes = groups
    if (count > most)
        for (let l = level - 1; l > after; l--) {
            const broader = groupsAt(nodes, l)
            const n = named(broader).length
            if (n < 2) break
            ;[boxLevel, boxes] = [l, broader]
            if (n <= most) break
        }
    return { steps: kept, nodes, level: Math.max(0, level), groups: count > 1 ? (named(boxes).length > most ? boxesAt(nodes, boxLevel, most) : boxes) : null, boxLevel }
}

/** The groups listed inside a box, when the slider is past the level of the boxes. One group alone
 *  says nothing the box does not. */
export function innerGroups(view: NestView, box: NoteGroup): NoteGroup[] {
    if (view.boxLevel === view.level || box.hub === null) return []
    const inner = named(groupsAt(box.nodes, view.level))
    return inner.length > 1 ? inner : []
}

/** The step into a box of a view. What was listed inside it is what it opens into. */
export function stepInto(view: NestView, box: NoteGroup): Step {
    const step = { level: view.boxLevel, hub: box.hub }
    return innerGroups(view, box).length ? { ...step, shown: view.level } : step
}

/** What each step is called. */
export const stepNames = (nest: Nest, steps: Step[]): string[] =>
    steps.map(s => {
        const hub = s.hub === null ? undefined : nest.byId.get(s.hub)
        return hub ? (hub.communityPathLabels?.[s.level] ?? hub.label) : LOOSE_NAME
    })

/** How many links run between each two groups, most first. */
export function linksBetween(groups: NoteGroup[], edges: GraphEdge[]): GroupLink[] {
    const groupOf = new Map<string, string>()
    for (const g of groups) for (const n of g.nodes) groupOf.set(n.id, g.key)
    const links = new Map<string, GroupLink>()
    for (const e of edges) {
        const from = groupOf.get(e.from)
        const to = groupOf.get(e.to)
        if (!from || !to || from === to) continue
        const [a, b] = from < to ? [from, to] : [to, from]
        const key = `${a} ${b}`
        const link = links.get(key)
        if (link) link.count++
        else links.set(key, { a, b, count: 1 })
    }
    return [...links.values()].sort((x, y) => y.count - x.count)
}

/** Every note on its own: no groups, and one of the five hues each, picked by its id so that it keeps it. */
export function graphAlone(g: GraphData, nodes: GraphNode[]): GraphData {
    return {
        nodes: nodes.map(n => {
            let h = 7
            for (let i = 0; i < n.id.length; i++) h = Math.imul(h ^ n.id.charCodeAt(i), 16777619)
            const hue = ((h ^ (h >>> 13)) >>> 0) % 5
            const { communityLabel, communityPathLabels, ...rest } = n
            return { ...rest, community: hue, communityPath: [hue] }
        }),
        edges: g.edges,
    }
}

/** The part of the graph with these nodes, each carrying only its group at `level`: one grouping,
 *  the same at every zoom. A note in no group carries none. */
export function graphAtLevel(g: GraphData, nodes: GraphNode[], level: number): GraphData {
    const size = new Map<number, number>()
    for (const n of nodes) {
        const id = n.communityPath?.[level]
        if (id !== undefined) size.set(id, (size.get(id) ?? 0) + 1)
    }
    const inside = new Set(nodes.map(n => n.id))
    const all = inside.size === g.nodes.length
    return {
        nodes: nodes.map(n => {
            const id = n.communityPath?.[level]
            const { community, communityLabel, communityPath, communityPathLabels, ...rest } = n
            if (id === undefined || size.get(id)! < MIN_GROUP) return rest
            const label = communityPathLabels?.[level] ?? communityLabel ?? n.label
            return { ...rest, community: id, communityLabel: label, communityPath: [id], communityPathLabels: [label] }
        }),
        edges: all ? g.edges : g.edges.filter(e => inside.has(e.from) && inside.has(e.to)),
    }
}
