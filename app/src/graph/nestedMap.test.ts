import { describe, expect, test } from 'bun:test'
import { sampleVaultGraph } from '../ui/_graphVault'
import { buildMap, clip, insideOf, nameNotes, nodeAt, nodeLike, nodeOfNote, placeBoxes, placeOf, type MapNode, type Rect } from './nestedMap'
import { buildNest, groupsAt } from './groupNest'
import { between, boxInView, cameraOn, carry, clampCamera, closest, onPane, deepest, REST, towards, zoomAt, zoomFigure, cameraIn, cameraOver, ledInto } from './mapCamera'

const graph = sampleVaultGraph()
const nest = buildNest(graph)
const pane = { w: 1280, h: 740 }
const cell = { w: 7, h: 18 }
const mapOf = (top = 2, size = pane, most = 14) => buildMap({ nest, edges: graph.edges, top, most, width: size.w, height: size.h })
const walk = (n: MapNode, f: (n: MapNode) => void) => (f(n), n.children.forEach(c => walk(c, f)))
const apart = (a: Rect, b: Rect) => a.x + a.w <= b.x + 1e-6 || b.x + b.w <= a.x + 1e-6 || a.y + a.h <= b.y + 1e-6 || b.y + b.h <= a.y + 1e-6
const inside = (a: Rect, b: Rect) => a.x >= b.x - 1e-6 && a.y >= b.y - 1e-6 && a.x + a.w <= b.x + b.w + 1e-6 && a.y + a.h <= b.y + b.h + 1e-6

describe('placeBoxes', () => {
    for (const n of [1, 2, 5, 14, 30])
        test(`${n} boxes are inside, apart, and there whatever their places`, () => {
            for (const spot of [(i: number) => ({ x: Math.sin(i * 7) * 9, y: Math.cos(i * 3) * 4 }), () => ({ x: 0, y: 0 })]) {
                const boxes = placeBoxes(Array.from({ length: n }, (_, i) => ({ ...spot(i), size: 3 + i * i })), 1.3)
                expect(boxes).toHaveLength(n)
                boxes.forEach((a, i) => {
                    expect(inside(a, { x: 0, y: 0, w: 1, h: 1 })).toBe(true)
                    for (let j = 0; j < i; j++) expect(apart(a, boxes[j]!)).toBe(true)
                })
            }
        })
})

describe('the map', () => {
    for (const [name, size, most] of [['wide', pane, 14], ['tall', { w: 420, h: 620 }, 5]] as const)
        for (const top of [0, 2, 4])
            test(`${name}, level ${top}: every box is in its own box, and every note in one place`, () => {
                const seen: string[] = []
                walk(mapOf(top, size, most), n => {
                    for (const c of n.children) expect(inside(c.rect, n.rect)).toBe(true)
                    if (n.children.length) return
                    for (const { node, x, y } of n.notes) {
                        seen.push(node.id)
                        expect(inside({ x, y, w: 0, h: 0 }, n.rect)).toBe(true)
                    }
                })
                expect(seen.sort()).toEqual(graph.nodes.map(n => n.id).sort())
            })
    test('steps lead back to their box, and a note to the box that shows it', () => {
        const map = mapOf()
        walk(map, n => expect(nodeAt(map, n.steps)).toBe(n))
        for (const n of graph.nodes) expect(nodeOfNote(map, n.id).notes.some(x => x.node.id === n.id)).toBe(true)
    })
    test('a box shows more the closer the camera is, and never less again', () => {
        const order = { name: 0, list: 1, open: 2 }
        walk(mapOf(), n => {
            if (!n.parent) return
            let last = 0
            for (let z = 0.5; z < 900; z *= 1.2) {
                const now = order[insideOf(n, z, cell)]
                expect(now).toBeGreaterThanOrEqual(last)
                last = now
            }
            expect(last).toBe(2)
        })
    })
    test('every box is open once the camera has gone to it', () => {
        walk(mapOf(), n => expect(insideOf(n, cameraOn(n.rect, pane).z, cell)).toBe('open'))
    })
})

test('a small pane goes near enough to show the notes', () => {
    const size = { w: 420, h: 620 }
    const map = mapOf(2, size, 5)
    for (const n of graph.nodes) {
        const node = nodeOfNote(map, n.id)
        expect(insideOf(node, deepest(node, size, cell), cell)).toBe('open')
        const spot = node.notes.find(x => x.node.id === n.id)!
        const c = cameraIn(node, size, cell, spot)
        expect(insideOf(node, c.z, cell)).toBe('open')
        expect(inside(onPane({ x: spot.x, y: spot.y, w: 0, h: 0 }, c), { x: 0, y: 0, ...size })).toBe(true)
    }
})

test('zooming in at the corner of a box ends with the box in view', () => {
    const size = { w: 1280, h: 740 }
    const map = mapOf(2, size)
    const leaf = map.children.find(c => !c.children.length)!
    const [x, y] = [leaf.rect.x + leaf.rect.w * 0.97, leaf.rect.y + leaf.rect.h * 0.95]
    const most = closest(leaf, size)
    let c = REST
    while (c.z < most) c = clampCamera(ledInto(zoomAt(c, Math.min(most, c.z * 1.3), (x - c.x) * c.z, (y - c.y) * c.z), c, leaf, size, most), size)
    const on = onPane(leaf.rect, c)
    const seen = (Math.min(on.x + on.w, size.w) - Math.max(on.x, 0)) * (Math.min(on.y + on.h, size.h) - Math.max(on.y, 0))
    expect(seen / Math.min(on.w * on.h, size.w * size.h)).toBeGreaterThan(0.8)
})

test('a share out of range never throws the camera off the map', () => {
    const to = { x: 163, y: 16, z: 1.3 }
    expect(between(REST, to, -4e7)).toEqual(REST)
    expect(between(REST, to, 9).z).toBeCloseTo(1.3)
})

test('with less room the box a person was in has one that stands in for it', () => {
    const wide = buildMap({ nest, edges: graph.edges, top: 2, most: 14, width: 1280, height: 740 })
    const tight = buildMap({ nest, edges: graph.edges, top: 2, most: 4, width: 420, height: 640 })
    for (const box of wide.children.filter(c => c.group!.hub !== null)) {
        const now = nodeLike(tight, box.group!.hub!, box.group!.nodes.length)
        expect(now.group!.nodes.some(n => n.id === box.group!.hub)).toBe(true)
        expect(Math.abs(Math.log(now.group!.nodes.length / box.group!.nodes.length))).toBeLessThan(0.7)
    }
})

test('hundreds of small islands stay a few boxes, and every note is in one', () => {
    const nodes = Array.from({ length: 1600 }, (_, i) => ({ id: `n${i}`, label: `Note ${i}`, kind: 'note' as const, communityPath: [i >> 2], communityPathLabels: [`g${i >> 2}`], position2d: [i % 40, (i / 40) | 0] as [number, number] }))
    const many = buildMap({ nest: buildNest({ nodes, edges: [] }), edges: [], top: 0, most: 14, width: 1280, height: 740 })
    expect(many.children).toHaveLength(15)
    expect(many.children.reduce((s, c) => s + c.group!.nodes.length, 0)).toBe(1600)
    expect(many.children.at(-1)!.notes).toHaveLength(1600 - 56)
})

test('notes with no place are set apart', () => {
    const nodes = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, label: `${i}`, kind: 'note' as const }))
    const map = buildMap({ nest: buildNest({ nodes, edges: [] }), edges: [], top: 0, most: 14, width: 1280, height: 740 })
    expect(new Set(map.notes.map(n => `${n.x.toFixed(1)},${n.y.toFixed(1)}`)).size).toBe(30)
    expect(map.notes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true)
})

describe('the camera', () => {
    const map = mapOf()
    test('going to a box ends in it, and it is all in view', () => {
        walk(map, n => {
            const c = cameraOn(n.rect, pane)
            if (n.parent) expect(boxInView(map, c, pane)).toBe(n)
            expect(inside(onPane(n.rect, c), { x: -0.01, y: -0.01, w: pane.w + 0.02, h: pane.h + 0.02 })).toBe(true)
        })
    })
    test('zooming keeps the point under the pointer, all the way through the glide', () => {
        const a = { x: 200, y: 100, z: 2 }
        const b = zoomAt(a, 9, 300, 400)
        for (const t of [0, 0.2, 0.7, 1]) {
            const c = between(a, b, t)
            expect(c.x + 300 / c.z).toBeCloseTo(350)
            expect(c.y + 400 / c.z).toBeCloseTo(300)
        }
    })
    test('out is never past the whole map', () => expect(clampCamera({ x: -50, y: 900, z: 0.4 }, pane)).toEqual(REST))
    test('turning the wheel anywhere ends among notes', () => {
        for (let px = 20; px < pane.w; px += 97)
            for (let py = 20; py < pane.h; py += 83) {
                let c = REST
                for (let i = 0; i < 60; i++) {
                    const at = { x: c.x + px / c.z, y: c.y + py / c.z }
                    const under = boxInView(map, c, pane)
                    const to = zoomAt(c, Math.min(c.z * 1.3, Math.max(c.z, closest(under, pane))), px, py)
                    const lead = towards(map, at.x, at.y, c.z)
                    c = clampCamera({ ...to, x: to.x + (lead.x - at.x) * 0.42, y: to.y + (lead.y - at.y) * 0.42 }, pane)
                }
                const near: Rect[] = []
                walk(map, n => n.children.length || near.push(...n.notes.map(x => onPane({ x: x.x, y: x.y, w: 0, h: 0 }, c))))
                expect(near.some(r => inside(r, { x: 0, y: 0, w: pane.w, h: pane.h }))).toBe(true)
            }
    })
    test('a rebuilt map shows a box where it was', () => {
        const [a, b] = [map.children[1]!.rect, map.children[3]!.rect]
        const c = cameraOn(a, pane)
        const moved = onPane(b, carry(c, a, { ...b, h: (b.w * a.h) / a.w }, pane))
        expect(moved.w).toBeCloseTo(onPane(a, c).w)
    })
    test('100 percent is the whole map', () => {
        expect(zoomFigure(1)).toBe(100)
        expect(zoomFigure(2.5)).toBe(250)
        expect(zoomFigure(43.21)).toBe(4320)
    })
})

test('names go where there is room: right, else left, else nowhere', () => {
    expect(nameNotes([{ x: 100, y: 0, label: 'Bread' }, { x: 110, y: 4, label: 'Dal' }, { x: 390, y: 60, label: 'Kimchi' }], cell, { x: 0, y: 0, w: 400, h: 90 })).toEqual(['right', null, 'left'])
})

test('clip counts wide characters', () => {
    expect(clip('Bread', 5)).toBe('Bread')
    expect(clip('漢字漢字', 5)).toBe('漢字…')
})

describe('a group found by name', () => {
    for (const [name, size, most] of [['wide', pane, 14], ['narrow', { w: 420, h: 640 }, 4]] as const)
        for (const top of [0, 1, 2, 3, 4])
            test(`${name}, level ${top}: the camera ends on its notes, from wherever it is listed`, () => {
                const map = mapOf(top, size, most)
                const listed = [...groupsAt(nest.nodes, top)]
                walk(map, n => listed.push(...(n.view.groups ?? [])))
                for (const group of listed) {
                    const ids = new Set(group.nodes.map(n => n.id))
                    const place = placeOf(map, group)
                    const { node, rect } = place
                    if (!rect) expect(node.group!.nodes.map(n => n.id).sort()).toEqual([...ids].sort())
                    const to = place.rect ? cameraOver(place.rect, node, size, cell, place.at) : cameraIn(node, size, cell)
                    const on = onPane(rect ?? node.rect, to)
                    expect(on.x + on.w / 2).toBeGreaterThan(0)
                    expect(on.x + on.w / 2).toBeLessThan(size.w)
                }
                // Two notes far apart in a box, which no list has but a pane can be too small for.
                walk(map, box => {
                    if (box.children.length || box.notes.length < 3) return
                    const ends = [...box.notes].sort((a, b) => a.x + a.y - b.x - b.y)
                    const some = [ends[0]!, ends.at(-1)!]
                    const place = placeOf(map, { ...box.group!, nodes: some.map(n => n.node) })
                    if (!place.rect) throw new Error('two of its notes are not the box')
                    const to = cameraOver(place.rect, place.node, size, cell, place.at)
                    const seen = some.map(n => onPane({ x: n.x, y: n.y, w: 0, h: 0 }, to)).filter(p => p.x >= 0 && p.x <= size.w && p.y >= 0 && p.y <= size.h)
                    expect(seen.length).toBeGreaterThan(0)
                })
            })
    for (const top of [0, 1, 2, 3, 4])
        test(`level ${top}: all of it is beside what covers the right of the pane`, () => {
            const map = mapOf(top)
            const covered = 270
            walk(map, n => {
                if (!n.parent) return
                const on = onPane(n.rect, cameraIn(n, pane, cell, undefined, covered))
                expect(on.x).toBeGreaterThanOrEqual(-0.01)
                expect(on.x + on.w).toBeLessThanOrEqual(pane.w - covered + 0.01)
                expect(on.y).toBeGreaterThanOrEqual(-0.01)
                expect(on.y + on.h).toBeLessThanOrEqual(pane.h + 0.01)
                // A drag, a wheel turn or a rebuilt map goes on from there.
                const to = cameraIn(n, pane, cell, undefined, covered)
                const still = clampCamera(to, pane, to)
                expect(still.z).toBeCloseTo(to.z)
                expect(still.x).toBeCloseTo(to.x)
                expect(still.y).toBeCloseTo(to.y)
            })
        })
    test('one spread over a few boxes in a box is where those are', () => {
        const map = mapOf(1)
        const outer = map.children.find(c => c.children.length > 3)!
        const some = outer.children.slice(0, 2)
        const { node, rect } = placeOf(map, { ...outer.group!, nodes: some.flatMap(c => c.group!.nodes) })
        expect(node).toBe(outer)
        for (const c of some) expect(inside(c.rect, rect!)).toBe(true)
    })
})
