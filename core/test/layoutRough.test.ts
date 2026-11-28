import { randomUUID } from 'node:crypto'
import { test, expect } from 'bun:test'
import { attachLayout, layoutBuildCounts } from '../src/layout-cache'
import { roughLayoutFrom } from '../src/layoutDiff'
import type { GraphData } from '../src/graph'
import { useSpawnBudget } from './spawnBudget'

useSpawnBudget()

function chain(n: number): GraphData {
    const nodes = Array.from({ length: n }, (_, i) => ({
        id: `n${i}`,
        label: `n${i}`,
        kind: 'note' as const,
    }))
    const edges = nodes.slice(1).map((nd, i) => ({
        from: `n${i}`,
        to: nd.id,
        kind: 'link' as const,
    }))
    return { nodes, edges }
}

function withAdded(g: GraphData, id: string): GraphData {
    return {
        nodes: [...g.nodes, { id, label: id, kind: 'note' }],
        edges: [...g.edges, { from: 'n7', to: id, kind: 'link' }],
    }
}

/** An onSettled callback, its call count, and a promise for its first call. */
function settled() {
    let calls = 0
    let resolve = () => {}
    const first = new Promise<void>(r => (resolve = r))
    return {
        cb: () => {
            calls++
            resolve()
        },
        first,
        calls: () => calls,
    }
}

const placed = (g: GraphData) =>
    g.nodes.every(
        n =>
            n.position?.every(Number.isFinite) &&
            n.position2d?.every(Number.isFinite),
    )

test('a graph needing a full settle comes back rough at once and settles behind it', async () => {
    const vault = `vault-${randomUUID()}`
    const s = settled()
    const rough = await attachLayout(chain(60), vault, { onSettled: s.cb })
    expect(rough.layoutPending).toBe(true)
    expect(placed(rough)).toBe(true)
    await s.first
    expect(s.calls()).toBe(1)
    const after = await attachLayout(chain(60), vault, { onSettled: s.cb })
    expect(after.layoutPending).toBeUndefined()
    expect(placed(after)).toBe(true)
    // The settled positions are the cached full settle's, the same a caller without onSettled gets.
    const plain = await attachLayout(chain(60), vault)
    expect(after.nodes.map(n => n.position)).toEqual(
        plain.nodes.map(n => n.position),
    )
    expect(layoutBuildCounts(vault)).toEqual({ full: 1, pinned: 0, reused: 0 })
})

test('a graph read while the settle runs is shown rough and starts no second settle', async () => {
    const vault = `vault-${randomUUID()}`
    const a = settled()
    const b = settled()
    await attachLayout(chain(60), vault, { onSettled: a.cb })
    const edited = await attachLayout(withAdded(chain(60), 'x'), vault, {
        onSettled: b.cb,
    })
    expect(edited.layoutPending).toBe(true)
    expect(placed(edited)).toBe(true)
    await Promise.all([a.first, b.first])
    expect(layoutBuildCounts(vault)).toEqual({ full: 1, pinned: 0, reused: 0 })
    // Rebuilt after the settle, the edited graph is a pinned diff against the fresh seed.
    const out = await attachLayout(withAdded(chain(60), 'x'), vault, {
        onSettled: b.cb,
    })
    expect(out.layoutPending).toBeUndefined()
    expect(layoutBuildCounts(vault)).toEqual({ full: 1, pinned: 1, reused: 0 })
})

test('a cached graph is never rough', async () => {
    const vault = `vault-${randomUUID()}`
    await attachLayout(chain(30), vault)
    const s = settled()
    const out = await attachLayout(chain(30), vault, { onSettled: s.cb })
    expect(out.layoutPending).toBeUndefined()
    expect(s.calls()).toBe(0)
})

test('roughLayoutFrom keeps placed nodes and puts a new one among its neighbours', () => {
    const prior = {
        pos3d: { a: [0, 0, 0], b: [2, 4, 6] } as Record<
            string,
            [number, number, number]
        >,
        pos2d: { a: [1, 1, 0], b: [3, 5, 0] } as Record<
            string,
            [number, number, number]
        >,
    }
    const graph: GraphData = {
        nodes: ['a', 'b', 'c', 'd'].map(id => ({
            id,
            label: id,
            kind: 'note' as const,
        })),
        edges: [
            { from: 'c', to: 'a', kind: 'link' },
            { from: 'b', to: 'c', kind: 'link' },
        ],
    }
    const out = roughLayoutFrom(prior, graph)
    expect(out.pos3d.a).toEqual([0, 0, 0])
    expect(out.pos2d.b).toEqual([3, 5, 0])
    expect(out.pos3d.c).toEqual([1, 2, 3])
    expect(out.pos2d.c).toEqual([2, 3, 0])
    expect(out.pos3d.d).toEqual([0, 0, 0])
})
