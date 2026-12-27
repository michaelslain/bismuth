// app/scripts/build-map-land.ts
//
// Generates the outlines behind the map layout's basemap (bases/MapBasemap.tsx): land and lakes from
// Natural Earth's 1:10m physical vectors, which are public domain, at two levels of detail.
//
//   app/src/assets/map/land-coarse.json   the whole world down to a zoom of 5
//   app/src/assets/map/land-fine.json     every zoom after that
//
//   cd app && bun run map:land             downloads the pinned release
//   cd app && bun run map:land -- <dir>    reads the same .geojson files from <dir>
//
// The files are committed, so a build needs no network. Each ring is simplified (Douglas-Peucker) to
// well under a pixel at the deepest zoom its level is drawn at, then packed by bases/mapLand.ts.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { packRings, unpackRings, type LandJson, type LngLat } from '../src/bases/mapLand'

const RELEASE = 'v5.1.2'
const SOURCE = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${RELEASE}/geojson`
const OUT_DIR = join(import.meta.dir, '..', 'src', 'assets', 'map')

/** `tolerance` and `step` are degrees. `lakes` is the highest Natural Earth scalerank kept: 0 is the
 *  Great Lakes, higher is smaller. */
const LEVELS = [
    { name: 'coarse', tolerance: 0.02, step: 0.01, lakes: 2 },
    { name: 'fine', tolerance: 0.001, step: 0.001, lakes: 6 },
]

type Feature = {
    properties: { scalerank: number | null; name: string | null }
    geometry:
        | { type: 'Polygon'; coordinates: LngLat[][] }
        | { type: 'MultiPolygon'; coordinates: LngLat[][][] }
}

const dir = process.argv[2]

async function features(name: string): Promise<Feature[]> {
    const file = `ne_10m_${name}.geojson`
    if (dir) return (await Bun.file(join(dir, file)).json()).features
    const res = await fetch(`${SOURCE}/${file}`)
    if (!res.ok) throw new Error(`${SOURCE}/${file}: ${res.status}`)
    return ((await res.json()) as { features: Feature[] }).features
}

const ringsOf = (all: Feature[]): LngLat[][] =>
    all.flatMap(f =>
        f.geometry.type === 'Polygon' ? f.geometry.coordinates : f.geometry.coordinates.flat(),
    )

/** Squared distance in degrees from `p` to the segment `a`-`b`, east-west shrunk by the latitude. */
function offLine(p: LngLat, a: LngLat, b: LngLat): number {
    const k = Math.cos((p[1] * Math.PI) / 180)
    const dx = (b[0] - a[0]) * k
    const dy = b[1] - a[1]
    const px = (p[0] - a[0]) * k
    const py = p[1] - a[1]
    const len = dx * dx + dy * dy
    const t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0
    return (px - t * dx) ** 2 + (py - t * dy) ** 2
}

/** Douglas-Peucker on a closed ring, split at the point farthest from its first. */
function simplify(ring: LngLat[], tolerance: number): LngLat[] {
    const last = ring.length - 1
    let far = 0
    let best = -1
    ring.forEach((p, i) => {
        const d = (p[0] - ring[0][0]) ** 2 + (p[1] - ring[0][1]) ** 2
        if (d > best) [best, far] = [d, i]
    })
    const keep = new Set([0, far, last])
    const spans = [
        [0, far],
        [far, last],
    ]
    while (spans.length) {
        const [a, b] = spans.pop()!
        let at = -1
        let worst = tolerance * tolerance
        for (let i = a + 1; i < b; i++) {
            const d = offLine(ring[i], ring[a], ring[b])
            if (d > worst) [worst, at] = [d, i]
        }
        if (at < 0) continue
        keep.add(at)
        spans.push([a, at], [at, b])
    }
    return ring.filter((_, i) => keep.has(i))
}

function inside([x, y]: LngLat, ring: LngLat[]): boolean {
    let is = false
    ring.forEach(([bx, by], i) => {
        const [ax, ay] = ring[(i || ring.length) - 1]
        if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) is = !is
    })
    return is
}

type Lake = { name: string; rank: number; rings: LngLat[][] }

/** Is every point of `bay` in the water of `lake`, or on its shore? The two shores are drawn from the
 *  same points, give or take less than the finest level can hold. */
function partOf(bay: Lake, lake: Lake): boolean {
    const shore = lake.rings[0]
    const shared = new Set(shore.map(String))
    const slack = Math.min(...LEVELS.map(l => l.step)) ** 2
    return bay.rings[0].every(
        p =>
            shared.has(String(p)) ||
            inside(p, shore) ||
            shore.some((q, i) => i > 0 && offLine(p, shore[i - 1], q) < slack),
    )
}

/** The lakes without the bays Natural Earth also lists on their own (Georgian Bay is part of Lake
 *  Huron): the basemap fills by the even-odd rule, so water covered twice would show as land. */
function withoutBays(all: Lake[]): Lake[] {
    return all.filter(bay => {
        const lake = all.find(l => l.rings[0].length > bay.rings[0].length && partOf(bay, l))
        if (lake) console.log(`${bay.name}: part of ${lake.name}`)
        return !lake
    })
}

// Land already holds every island Natural Earth draws at this scale but a few specks, so its separate
// minor islands file is left out: a second copy of a ring would cancel the first.
const land = ringsOf(await features('land'))
const lakes = withoutBays(
    (await features('lakes')).flatMap(({ properties, geometry }) =>
        (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).map(rings => ({
            name: properties.name ?? 'unnamed',
            rank: properties.scalerank ?? Infinity,
            rings,
        })),
    ).filter(l => l.rank <= Math.max(...LEVELS.map(level => level.lakes))),
)

mkdirSync(OUT_DIR, { recursive: true })
for (const level of LEVELS) {
    // A ring of fewer than four points (three corners and the first again) encloses nothing.
    const pack = (rings: LngLat[][]) => {
        const kept = rings.map(r => simplify(r, level.tolerance)).filter(r => r.length > 3)
        const packed = packRings(kept, level.step)
        if (unpackRings(packed, level.step).length !== kept.length)
            throw new Error(`${level.name}: the packed rings do not read back`)
        return packed
    }
    const json: LandJson = {
        source: `Natural Earth 1:10m ${RELEASE}, public domain`,
        step: level.step,
        land: pack(land),
        lakes: pack(lakes.filter(l => l.rank <= level.lakes).flatMap(l => l.rings)),
    }
    const text = JSON.stringify(json) + '\n'
    const path = join(OUT_DIR, `land-${level.name}.json`)
    writeFileSync(path, text)
    console.log(`${path}: ${Math.round(text.length / 1024)} KB`)
}
