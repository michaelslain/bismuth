// The made-up vault as a map, held still by a camera, for the stories of what is drawn on it.
import { sampleVaultGraph } from '../ui/_graphVault'
import { groupColors, LOOSE_COLOR } from './groupColors'
import { buildNest, viewOf } from './groupNest'
import { cameraIn, onPane, REST, type Camera } from './mapCamera'
import { buildMap, type MapNode } from './nestedMap'
import type { MapScreen } from './mapScreen'

export const PANE = { w: 900, h: 560 }
const CELL = { w: 7, h: 18 }

const graph = sampleVaultGraph()
const nest = buildNest(graph)
export const sampleMap = buildMap({ nest, edges: graph.edges, top: 0, most: 14, width: PANE.w, height: PANE.h })
const colors = groupColors(viewOf(nest, [], 0).groups ?? [])

/** The first box that holds notes and no boxes. */
export function leafOf(node: MapNode): MapNode {
    return node.children.length ? leafOf(node.children[0]!) : node
}

/** Near enough to `node` to see into it, or all of the map. */
export const cameraTo = (node: MapNode): Camera => cameraIn(node, PANE, CELL)

export function screenAt(camera: Camera = REST, over: Partial<MapScreen> = {}): MapScreen {
    return {
        at: r => onPane(r, camera),
        pane: () => PANE,
        cell: () => CELL,
        zoom: () => camera.z,
        colorOf: node => {
            let n = node
            while (n.parent?.group) n = n.parent
            return (n.group && colors.get(n.group.key)) || LOOSE_COLOR
        },
        glyph: id => ((nest.degree.get(id) ?? 0) > 8 ? '@' : 'o'),
        lit: () => null,
        hovered: () => null,
        onHover: () => {},
        onHoverNote: () => {},
        onEnter: () => {},
        onNote: () => {},
        ...over,
    }
}
