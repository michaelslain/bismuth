import { expect, test } from 'bun:test'
import coarse from '../assets/map/land-coarse.json'
import fine from '../assets/map/land-fine.json'
import { geoToScreen, project } from './mapCoords'
import { landPath, packRings, readLand, unpackRings, type LngLat } from './mapLand'

const SZ = { w: 800, h: 600 }
const WORLD = { coarse: readLand(coarse), fine: readLand(fine) }

/** The path's rings as screen points. */
const ringsOf = (d: string) =>
    d
        .split('Z')
        .filter(Boolean)
        .map(r => r.slice(1).split('L').map(p => p.split(' ').map(Number)))

/** Whether the path covers a screen point, by the even-odd rule the basemap fills with. */
function covers(d: string, x: number, y: number): boolean {
    let inside = false
    for (const ring of ringsOf(d))
        ring.forEach(([bx, by], i) => {
            const [ax, ay] = ring[(i || ring.length) - 1]
            if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside
        })
    return inside
}

/** Is this place drawn as dry land, on a map centred `east` pixels to its west? */
function isLand(level: keyof typeof WORLD, lat: number, lng: number, zoom: number, east = 0): boolean {
    const p = project(lat, lng, zoom)
    const centre = { x: p.x - east, y: p.y }
    const at = geoToScreen(lat, lng, SZ, centre, zoom)
    const { land, lakes } = WORLD[level]
    return (
        covers(landPath(land, SZ, centre, zoom), at.x, at.y) &&
        !covers(landPath(lakes, SZ, centre, zoom), at.x, at.y)
    )
}

test('packed rings read back to the grid they were rounded to', () => {
    const rings: LngLat[][] = [
        [[-180, -90], [180, 85.05], [0.004, -0.004], [-180, -90]],
        [[12.34, 56.78], [12.35, 56.78], [12.35, 56.79], [12.34, 56.78]],
    ]
    const back = unpackRings(packRings(rings, 0.01), 0.01)
    expect(back.map(r => r.length)).toEqual([4, 4])
    back.flat().forEach(([lng, lat], i) => {
        expect(Math.abs(lng - rings.flat()[i][0])).toBeLessThanOrEqual(0.005001)
        expect(Math.abs(lat - rings.flat()[i][1])).toBeLessThanOrEqual(0.005001)
    })
})

const PLACES: [string, number, number, boolean][] = [
    ['Madrid', 40.42, -3.7, true],
    ['Rome', 41.9, 12.5, true],
    ['Denver', 39.74, -104.99, true],
    ['Alice Springs', -23.7, 133.88, true],
    ['Antananarivo', -18.88, 47.5, true],
    ['the South Pole side of Antarctica', -80, 60, true],
    ['the mid Atlantic', 30, -40, false],
    ['the Tyrrhenian Sea', 40, 12, false],
    ['Hudson Bay', 60, -86, false],
    ['the Caspian Sea', 41, 51, false],
    ['Lake Michigan', 43.5, -87, false],
    ['Lake Victoria', -1, 33, false],
    ['Georgian Bay, a part of Lake Huron', 45.3, -81, false],
    ['the North Channel of Lake Huron', 46.05, -82.8, false],
    ['Whitefish Bay on Lake Superior', 46.65, -84.8, false],
]

test.each(PLACES)('%s is on the right side of the coast at every zoom', (_n, lat, lng, land) => {
    for (const zoom of [1, 2, 3, 4, 5]) expect(isLand('coarse', lat, lng, zoom)).toBe(land)
    for (const zoom of [6, 8, 10, 14, 18]) expect(isLand('fine', lat, lng, zoom)).toBe(land)
})

test('an island is land once the zoom shows it, in the sea or in a lake', () => {
    const manitoulin = [45.75, -82.2]
    for (const [lat, lng] of [manitoulin, [66.256, 13.045], [50.865, -126.833], [-8.32, 143.397]])
        for (const zoom of [8, 10]) expect(isLand('fine', lat, lng, zoom)).toBe(true)
})

test('no outline is held twice, which the even-odd fill would cancel', () => {
    for (const json of [coarse, fine])
        for (const packed of [json.land, json.lakes]) {
            const rings = unpackRings(packed, json.step).map(String)
            expect(new Set(rings).size).toBe(rings.length)
        }
})

test('cutting the outlines at the view changes nothing inside it', () => {
    // The same place seen at the middle, near an edge and in a corner of the view.
    for (const [, lat, lng, land] of PLACES)
        for (const zoom of [2, 5, 9])
            for (const east of [-395, -200, 200, 395])
                expect(isLand('fine', lat, lng, zoom, east)).toBe(land)
})

test('a path stays inside the view and small, however deep the zoom', () => {
    for (const zoom of [6, 10, 18]) {
        const d = landPath(WORLD.fine.land, SZ, project(37.8, -122.45, zoom), zoom)
        expect(d.length).toBeLessThan(300_000)
        for (const [x, y] of ringsOf(d).flat()) {
            expect(x).toBeGreaterThanOrEqual(-8.1)
            expect(x).toBeLessThanOrEqual(SZ.w + 8.1)
            expect(y).toBeGreaterThanOrEqual(-8.1)
            expect(y).toBeLessThanOrEqual(SZ.h + 8.1)
        }
    }
})

test('open ocean draws no path', () => {
    expect(landPath(WORLD.fine.land, SZ, project(-40, -120, 8), 8)).toBe('')
})
