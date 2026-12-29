// Runs a graph scope under Solid's browser build (`bun --conditions=browser`), where memos follow their
// signals, and prints what the slider says at each step. graphScope.test.ts reads it.
import { createRoot } from 'solid-js'
import type { GraphData } from '../../../core/src/graph'
import { createGraphScope } from './graphScope'
import { setGraphDetail } from './graphLayers'
import { buildMap } from './nestedMap'

/** 32 areas of 16 notes, each area two topics of 8. */
function graph(): GraphData {
    const nodes: GraphData['nodes'] = Array.from({ length: 512 }, (_, i) => ({
        id: `n${i}`, label: `Note ${i}`, kind: 'note' as const, position2d: [i, i % 7] as [number, number],
        communityPath: [i >> 4, i >> 3], communityPathLabels: [`area ${i >> 4}`, `topic ${i >> 3}`],
    }))
    return { nodes, edges: nodes.filter((_, i) => i % 8).map(n => ({ from: n.id, to: `n${Number(n.id.slice(1)) & ~7}`, kind: 'link' as const })) }
}

const seen: unknown[] = []
createRoot(() => {
    const g = graph()
    setGraphDetail(1)
    const scope = createGraphScope(() => g, () => 'boxes', () => 32)
    const go = () => {
        const box = scope.view().steps.length ? scope.view().steps[0]!.hub : scope.view().groups![0]!.hub
        const map = buildMap({ nest: scope.nest(), edges: g.edges, top: scope.top(), shown: scope.shown(), most: 32, width: 1000, height: 700 })
        scope.setSteps(map.children.find(c => c.group!.hub === box)!.steps)
    }
    go()
    seen.push([scope.count(), scope.auto()])
    scope.setStop(null)
    go()
    // 16 notes do not divide on their own, and the slider stays to say otherwise.
    seen.push([scope.count(), scope.stop(), scope.auto()])
    seen.push(scope.stops().length > 1)
    scope.setStop('1')
    go()
    seen.push([scope.count(), scope.auto()])
})
console.log(JSON.stringify(seen))
