// What part of the graph is on screen: which groups a person has gone into, the detail level, and
// the graph the field draws for it. GraphView holds one; the logic itself is groupNest.ts.
import { createMemo, createSignal, type Accessor } from 'solid-js'
import type { GraphData } from '../../../core/src/graph'
import { degreeCuts, tierForCuts } from './flatField'
import { graphDetail, setGraphDetail } from './graphLayers'
import { ALONE, buildNest, graphAlone, graphAtLevel, groupsAt, innerGroups, levelFor, named, OWN_PICK, SMALL_GROUPS, smallLevel, stepInto, stepNames, viewOf } from './groupNest'
import { stepKey } from './nestedMap'
import type { NoteGroup, Step } from './groupNest'

/** `boxes`: a map of boxes in boxes, down to the notes. `whole`: every note at once.
 *  `small`: a little graph, always the amount the graph picks itself. */
export type ScopeKind = 'boxes' | 'whole' | 'small'

/** The slider's first stop: no groups. */
export const NONE = 'none'

const GLYPHS = ['.', 'o', '@']

export function createGraphScope(graph: Accessor<GraphData>, kind: Accessor<ScopeKind>, most: Accessor<number>) {
    const [steps, setSteps] = createSignal<Step[]>([])
    const [shown, setShown] = createSignal<ReadonlyMap<string, number>>(new Map())
    const nest = createMemo(() => buildNest(graph()))
    const top = createMemo(() => {
        if (kind() === 'small') return smallLevel(nest(), levelFor(nest(), null, SMALL_GROUPS))
        const detail = graphDetail()
        return levelFor(nest(), detail === 'none' ? null : detail, kind() === 'boxes' ? most() : SMALL_GROUPS)
    })
    /** Every note on its own. */
    const alone = () => kind() !== 'small' && graphDetail() === 'none'
    /** What is on screen with all of the map in view. */
    const whole = createMemo(() => viewOf(nest(), [], top(), most()))
    const view = createMemo(() => {
        if (kind() === 'boxes') return viewOf(nest(), steps(), top(), most())
        return { steps: [], nodes: nest().nodes, level: top(), boxLevel: top(), groups: null }
    })
    const cuts = createMemo(() => degreeCuts(graph().nodes.map(n => nest().degree.get(n.id) ?? 0)))
    /** Box key to the smaller groups listed in it. */
    const inner = createMemo(() => new Map((view().groups ?? []).map(box => [box.key, innerGroups(view(), box)])))
    /** Every group find can list: those on screen, boxes or what they list, else those of the whole graph. */
    const listed = createMemo<NoteGroup[]>(() => {
        const boxes = view().groups
        if (alone()) return []
        if (!boxes) return groupsAt(nest().nodes, top())
        const all = boxes.flatMap(box => (inner().get(box.key)?.length ? inner().get(box.key)! : [box]))
        return all.sort((a, b) => +(a.hub === null) - +(b.hub === null) || b.nodes.length - a.nodes.length)
    })
    /** The box a listed group is in, or is. */
    const boxOf = (group: NoteGroup) => view().groups?.find(b => b.key === group.key || inner().get(b.key)?.some(g => g.key === group.key))
    /** How many groups each level makes of what is on screen. */
    const counts = createMemo(() => Array.from({ length: nest().levels }, (_, level) => named(groupsAt(view().nodes, level)).length))
    /** The slider's stops: none, then few groups to many. Inside a group, the levels that split it. */
    const stops = createMemo(() => {
        const last = view().steps.at(-1)
        // Among notes there is nothing to regroup, unless a pick made here is why they are notes.
        if (last && !shown().has(stepKey(last)) && !view().groups) return []
        const some = counts()
            .map((count, level) => ({ id: `${level}`, label: `${count} groups`, level, count }))
            .filter(s => s.count > 1 && (!last || s.level > last.level))
        return some.length ? [{ id: NONE, label: 'no groups' }, ...some] : []
    })
    const ownStep = () => (kind() === 'boxes' ? view().steps.at(-1) : undefined)
    /** Whether the notes stand with no groups where the slider acts. */
    const bare = () => (ownStep() ? !view().groups : alone())
    return {
        view,
        listed,
        stops,
        alone,
        /** The stop the slider stands at. */
        stop: () => (bare() ? NONE : `${view().level}`),
        /** How many groups that makes. */
        count: () => (bare() ? 0 : (counts()[view().level] ?? 0)),
        /** Whether the graph picks the amount itself. */
        auto: () => {
            const last = ownStep()
            if (!last) return graphDetail() === null
            const own = shown().get(stepKey(last))
            return own === undefined ? last.shown === undefined || graphDetail() === null : own === OWN_PICK
        },
        boxOf,
        /** Whether there are groups to make a map of. */
        grouped: () => !!whole().groups,
        /** The groups a colour is given to. */
        outermost: () => (kind() === 'boxes' ? whole().groups : null) ?? listed(),
        /** Key of the outermost group the camera is in. */
        outermostKey: () => {
            const step = view().groups ? view().steps[0] : undefined
            return step && whole().groups?.find(g => (step.hub === null ? g.hub === null : g.nodes.some(n => n.id === step.hub)))?.key
        },
        names: createMemo(() => stepNames(nest(), view().steps)),
        /** The notes on screen as the field draws them. Of two on one character the later shows, so the
         *  best linked come last. */
        field: createMemo(() => alone() ? graphAlone(graph(), [...nest().nodes].reverse()) : graphAtLevel(graph(), [...view().nodes].reverse(), view().level)),
        glyph: (id: string) => GLYPHS[tierForCuts(nest().degree.get(id) ?? 0, cuts())]!,
        nest,
        top,
        /** The levels picked inside groups, by `stepKey`. */
        shown,
        /** Where the map's camera is. */
        setSteps,
        /** The steps to a listed group. */
        stepsTo: (group: NoteGroup): Step[] => {
            // Among the notes the list is that of the whole graph.
            const from = view().groups ? view() : whole()
            const box = from.groups?.find(b => b.key === group.key || b.nodes.some(n => n.id === group.nodes[0]!.id))
            if (!box) return []
            const into = [...from.steps, stepInto(from, box)]
            return box.key === group.key ? into : [...into, { level: from.level, hub: group.hub }]
        },
        /** Takes a stop of the slider; null is the graph's own pick. */
        setStop: (id: string | null) => {
            const last = ownStep()
            if (last)
                setShown(m => {
                    const next = new Map(m)
                    if (id === null) graphDetail() === null ? next.delete(stepKey(last)) : next.set(stepKey(last), OWN_PICK)
                    else next.set(stepKey(last), id === NONE ? ALONE : Number(id))
                    return next
                })
            else setGraphDetail(id === null || id === NONE ? id : nest().levels > 1 ? Number(id) / (nest().levels - 1) : 0)
        },
    }
}
