import { describe, expect, test } from 'bun:test'
import type { GraphData, GraphNode } from '../../../core/src/graph'
import { ALONE, graphAlone, boxesFor, buildNest, autoLevel, graphAtLevel, groupsAt, innerGroups, levelFor, linksBetween, LOOSE_NAME, smallLevel, stepInto, stepNames, viewOf } from './groupNest'

/** 2 areas x 4 topics x 4 themes x 8 notes, plus three notes on their own. */
function nested(): GraphData {
    const nodes: GraphNode[] = []
    const edges: GraphData['edges'] = []
    for (let i = 0; i < 256; i++) {
        const path = [i >> 7, i >> 5, i >> 3]
        nodes.push({ id: `n${i}`, label: `Note ${i}`, kind: 'note', communityPath: path, communityPathLabels: [`area ${path[0]}`, `topic ${path[1]}`, `theme ${path[2]}`], position2d: [i, 0] })
        if (i % 8) edges.push({ from: `n${i}`, to: `n${i - (i % 8)}`, kind: 'link' })
        else if (i % 32) edges.push({ from: `n${i}`, to: `n${i - (i % 32)}`, kind: 'link' })
        else if (i) edges.push({ from: `n${i}`, to: 'n0', kind: 'link' })
    }
    for (let i = 0; i < 3; i++) nodes.push({ id: `lone${i}`, label: `Lone ${i}`, kind: 'note', communityPath: [10 + i, 20 + i, 50 + i], communityPathLabels: ['x', 'x', 'x'] })
    return { nodes, edges }
}
const g = nested()
const nest = buildNest(g)

describe('groupsAt', () => {
    test('biggest first, with the notes in no group gathered last', () => {
        const groups = groupsAt(nest.nodes, 1)
        expect(groups).toHaveLength(9)
        expect(groups.slice(0, 8).every(x => x.nodes.length === 32)).toBe(true)
        expect(groups.at(-1)).toMatchObject({ name: LOOSE_NAME, hub: null })
        expect(groups.at(-1)!.nodes).toHaveLength(3)
    })
    test('a group leads with its best linked note', () => {
        expect(groupsAt(nest.nodes, 0).find(x => x.name === 'area 0')!.nodes[0]!.id).toBe('n0')
    })
})

describe('going in', () => {
    test('a big group opens into smaller groups, a small one into its notes', () => {
        const top = viewOf(nest, [], 0)
        const area = top.groups!.find(x => x.name === 'area 1')!
        const inside = viewOf(nest, [stepInto(top, area)], 0)
        expect(inside.groups!.map(x => x.name).sort()).toEqual(['topic 4', 'topic 5', 'topic 6', 'topic 7'])
        const notes = viewOf(nest, [stepInto(top, area), stepInto(inside, inside.groups![0]!)], 0)
        expect(notes.groups).toBeNull()
        expect(notes.nodes).toHaveLength(32)
    })
    test('the notes in no group open as notes', () => {
        const top = viewOf(nest, [], 0)
        const view = viewOf(nest, [stepInto(top, top.groups!.at(-1)!)], 0)
        expect(view.groups).toBeNull()
        expect(view.nodes.map(n => n.id).sort()).toEqual(['lone0', 'lone1', 'lone2'])
    })
    test('the slider regroups inside a group too, never at a level broader than the group', () => {
        const step = { level: 0, hub: 'n0' }
        expect(viewOf(nest, [{ ...step, shown: 2 }], 0).level).toBe(2)
        expect(viewOf(nest, [{ ...step, shown: 0 }], 0).level).toBe(1)
    })
    test('too many groups are listed inside the broader ones, and open into what was listed', () => {
        const view = viewOf(nest, [], 2)
        expect(view).toMatchObject({ level: 2, boxLevel: 1 })
        const topic = view.groups!.find(x => x.name === 'topic 3')!
        const listed = innerGroups(view, topic).map(x => x.name).sort()
        expect(listed).toEqual(['theme 12', 'theme 13', 'theme 14', 'theme 15'])
        expect(innerGroups(view, view.groups!.at(-1)!)).toEqual([])
        expect(stepInto(view, topic)).toEqual({ level: 1, hub: 'n96', shown: 2 })
        expect(innerGroups(viewOf(nest, [], 1), topic)).toEqual([])
    })
    test('a small pane gets fewer boxes', () => {
        expect([boxesFor(1280, 740), boxesFor(640, 720), boxesFor(300, 300)]).toEqual([14, 9, 4])
        expect(viewOf(nest, [], 2, 4)).toMatchObject({ level: 2, boxLevel: 0 })
    })
    test('a group that is gone after a change leaves the one around it', () => {
        const view = viewOf(nest, [{ level: 0, hub: 'n0' }, { level: 1, hub: 'deleted' }], 0)
        expect(view.steps).toEqual([{ level: 0, hub: 'n0' }])
    })
    test('names the steps on the way', () => {
        expect(stepNames(nest, [{ level: 0, hub: 'n0' }, { level: 1, hub: 'n32' }, { level: 2, hub: null }])).toEqual(['area 0', 'topic 1', LOOSE_NAME])
    })
})

test('a vault with no groups shows its notes', () => {
    const plain = buildNest({ nodes: Array.from({ length: 60 }, (_, i) => ({ id: `${i}`, label: `${i}`, kind: 'note' as const })), edges: [] })
    expect(viewOf(plain, [], 0).groups).toBeNull()
    expect(autoLevel(plain, 14)).toBe(0)
})

test('the graph picks the level nearest the number of groups there is room for', () => {
    expect(autoLevel(nest, 14)).toBe(1)
    expect(autoLevel(nest, 1)).toBe(0)
})

test('no groups: every note keeps one of five hues, and nothing is named', () => {
    const g = { nodes: nest.nodes, edges: [] }
    const alone = graphAlone(g, nest.nodes).nodes
    expect(alone).toHaveLength(nest.nodes.length)
    expect(new Set(alone.map(n => n.community)).size).toBe(5)
    expect(alone.some(n => n.communityPathLabels || n.communityLabel)).toBe(false)
    expect(graphAlone(g, [...nest.nodes].reverse()).nodes.reverse().map(n => n.community)).toEqual(alone.map(n => n.community))
})

test('no groups inside a group shows its notes', () => {
    const top = viewOf(nest, [], 0)
    const into = stepInto(top, top.groups![0]!)
    expect(viewOf(nest, [into], 0).groups).not.toBeNull()
    expect(viewOf(nest, [{ ...into, shown: ALONE }], 0).groups).toBeNull()
})

test("the slider's place is a share of its length", () => {
    expect([null, 0, 0.5, 1].map(d => levelFor(nest, d, 14))).toEqual([1, 0, 1, 2])
})

test('a place on the slider with one group moves to the first that divides', () => {
    const one = nest.nodes.map(n => ({ ...n, communityPath: [0, ...n.communityPath!], communityPathLabels: ['all', ...n.communityPathLabels!] }))
    expect(levelFor(buildNest({ nodes: one, edges: [] }), 0, 14)).toBe(1)
})

test('the little graph stays at a level it can name', () => {
    expect(smallLevel(nest, 2)).toBe(1)
    expect(smallLevel(nest, 0)).toBe(0)
})

test('links between groups are counted once a pair, most first', () => {
    const links = linksBetween(groupsAt(nest.nodes, 0), g.edges)
    expect(links).toEqual([{ a: '0:0', b: '0:1', count: 4 }])
})

test('one level of the graph keeps one group a note, and only the links inside', () => {
    const inside = nest.nodes.filter(n => n.communityPath![0] === 0)
    const cut = graphAtLevel(g, inside, 1)
    expect(cut.nodes).toHaveLength(128)
    expect(cut.nodes.find(n => n.id === 'n40')).toMatchObject({ community: 1, communityPath: [1], communityPathLabels: ['topic 1'] })
    expect(cut.edges.every(e => cut.nodes.some(n => n.id === e.from) && cut.nodes.some(n => n.id === e.to))).toBe(true)
    expect(graphAtLevel(g, g.nodes, 1).nodes.find(n => n.id === 'lone1')!.communityPath).toBeUndefined()
})
