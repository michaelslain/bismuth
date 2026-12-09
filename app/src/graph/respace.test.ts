import { beforeEach, describe, expect, it } from 'bun:test'
import {
    type Vec3,
    medianNearestNeighborDistance,
    scaleToSpacing,
    createSpacingCache,
    cloneVec3Array,
    resetSpacingWarningForTests,
    SPACING_CACHE_MAX_ENTRIES,
} from './respace'

// scaleToSpacing's degenerate-majority console.warn is throttled to once PER PROCESS (see respace.ts
// and task-6 review round 2), which — left alone — would make whichever test in this file happens to
// exercise that path FIRST silently absorb the warning for every test after it. Reset before every
// test, unconditionally, so each one observes the warning fresh regardless of run order.
beforeEach(() => {
    resetSpacingWarningForTests()
})

// ---- fixtures -------------------------------------------------------------------------------
//
// Deterministic point clouds (no Math.random — matches the rest of app/src/graph's fixtures, e.g.
// AsciiGraphRenderer.test.ts's trig-based sampleGraph()). A Fibonacci-sphere-style spiral: golden-
// angle steps around, sqrt-growing radius outward. Aperiodic by construction (the golden angle is
// irrational relative to a full turn), so it has none of a symmetric ring's distance TIES — every
// nearest-neighbour relationship in the fixture is unambiguous, which the rank-order test below
// depends on.
const GOLDEN_ANGLE = 2.399963229728653

function spiralCloud(n: number, radiusScale = 10): Vec3[] {
    const pts: Vec3[] = []
    for (let i = 0; i < n; i++) {
        const r = Math.sqrt(i + 1) * radiusScale
        const theta = i * GOLDEN_ANGLE
        const phi = ((i * 0.6180339887) % 1) * Math.PI
        pts.push([
            r * Math.sin(phi) * Math.cos(theta),
            r * Math.sin(phi) * Math.sin(theta),
            r * Math.cos(phi),
        ])
    }
    return pts
}

/** Independent (re-implemented, not imported from respace.ts) nearest-neighbour rank list for every
 *  point, nearest-first, by INDEX. Used to check `scaleToSpacing` doesn't reorder anything — kept
 *  deliberately separate from the module's own `medianNearestNeighborDistance` so a shared bug in
 *  the distance math can't hide from both the implementation and its test. */
function neighborRanks(positions: readonly Vec3[]): number[][] {
    return positions.map((p, i) => {
        const others = positions
            .map((q, j) => ({
                j,
                d: Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]),
            }))
            .filter(e => e.j !== i)
            .sort((a, b) => a.d - b.d)
        return others.map(e => e.j)
    })
}

/** Independent median-nearest-neighbour-distance measurement, re-implemented (not imported from
 *  respace.ts) for the same reason as `neighborRanks` — a black-box check on the OUTPUT of
 *  scaleToSpacing, not a re-run of the code that produced it. */
function measuredSpacing(positions: readonly Vec3[]): number {
    const nn = positions.map((p, i) => {
        let best = Infinity
        positions.forEach((q, j) => {
            if (j === i) return
            const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
            if (d < best) best = d
        })
        return best
    })
    const s = [...nn].sort((a, b) => a - b)
    const mid = s.length >> 1
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Runs `fn` with `console.warn` replaced by a recording stub, restores the original afterward, and
 *  returns the args of every call captured. bun:test's `spyOn(console, "warn")` doesn't reliably
 *  intercept calls made from other modules in this Bun version (see core/test/daemon.test.ts's
 *  console.log precedent for the same workaround) — this manually monkeypatches instead. */
function captureWarnings(fn: () => void): unknown[][] {
    const warnings: unknown[][] = []
    const orig = console.warn
    console.warn = (...args: unknown[]) => {
        warnings.push(args)
    }
    try {
        fn()
    } finally {
        console.warn = orig
    }
    return warnings
}

// ---- medianNearestNeighborDistance -----------------------------------------------------------

describe('medianNearestNeighborDistance', () => {
    it('is the spacing on a simple evenly-spaced line', () => {
        const pts: Vec3[] = [
            [0, 0, 0],
            [1, 0, 0],
            [2, 0, 0],
            [3, 0, 0],
        ]
        expect(medianNearestNeighborDistance(pts)).toBeCloseTo(1, 10)
    })

    it('is the MEDIAN, not the min or mean, when per-point nearest-neighbour distances differ', () => {
        // Unevenly spaced line: gaps 1, 2, 3, 4 between consecutive points at x = 0, 1, 3, 6, 10. Each
        // point's own nearest-neighbour distance comes out different (1, 1, 2, 3, 4 — see below), so this
        // fixture discriminates median (2) from both min (1) and mean (2.2); the earlier "evenly-spaced
        // line" case above can't (every point's NN distance is the same 1 there, so min/mean/median all
        // agree and a min-instead-of-median bug would slip through it undetected).
        //   p0=0: nearest p1 (1)        p1=1: nearest p0 (1)        p2=3: nearest p1 (2)
        //   p3=6: nearest p2 (3)        p4=10: nearest p3 (4)
        //   sorted NN distances: [1, 1, 2, 3, 4] -> median = 2 (mean = 2.2, min = 1)
        const pts: Vec3[] = [
            [0, 0, 0],
            [1, 0, 0],
            [3, 0, 0],
            [6, 0, 0],
            [10, 0, 0],
        ]
        expect(medianNearestNeighborDistance(pts)).toBeCloseTo(2, 10)
    })

    it('is 0 for fewer than 2 points', () => {
        expect(medianNearestNeighborDistance([])).toBe(0)
        expect(medianNearestNeighborDistance([[5, 5, 5]])).toBe(0)
    })

    it('is 0 for a fully coincident cloud', () => {
        const pts: Vec3[] = [
            [1, 1, 1],
            [1, 1, 1],
            [1, 1, 1],
        ]
        expect(medianNearestNeighborDistance(pts)).toBe(0)
    })
})

// ---- scaleToSpacing: node-count independence ---------------------------------------------------

describe('scaleToSpacing — node-count independence', () => {
    it('hits the target spacing on a single cloud', () => {
        const cloud = spiralCloud(150, 7)
        const out = scaleToSpacing(cloud, 20)
        expect(measuredSpacing(out)).toBeCloseTo(20, 5)
    })

    it('100 vs 2000 nodes converge on comparable median nearest-neighbour distance for the same target', () => {
        // Two clouds of very different size and very different RAW spacing (spiralCloud's radius grows
        // with sqrt(n), so their untouched median NN distances differ substantially) — this is the
        // "node-count-independent spacing" property: after rescaling both to the SAME targetSpacing,
        // their resting spacing should land on (and therefore near each other at) that target,
        // regardless of how many nodes went in.
        const small = spiralCloud(100, 5)
        const large = spiralCloud(2000, 50)
        expect(measuredSpacing(small)).not.toBeCloseTo(
            measuredSpacing(large),
            0,
        ) // raw spacing genuinely differs

        const target = 15
        const smallOut = scaleToSpacing(small, target)
        const largeOut = scaleToSpacing(large, target)

        const smallSpacing = measuredSpacing(smallOut)
        const largeSpacing = measuredSpacing(largeOut)
        expect(smallSpacing).toBeCloseTo(target, 0)
        expect(largeSpacing).toBeCloseTo(target, 0)
        expect(Math.abs(smallSpacing - largeSpacing)).toBeLessThan(1)
    })
})

// ---- scaleToSpacing: pure rescale (THE LAW — "the layout may not lie") ------------------------

describe('scaleToSpacing — pure rescale (neighbour ranks preserved)', () => {
    it("preserves every point's full nearest-neighbour rank list on a non-trivial fixture", () => {
        const cloud = spiralCloud(60, 9)
        const before = neighborRanks(cloud)
        const after = neighborRanks(scaleToSpacing(cloud, 3))
        expect(after).toEqual(before)
    })

    it('preserves rank order under a DOWN-scale too (target smaller than the raw spacing)', () => {
        const cloud = spiralCloud(60, 40)
        const before = neighborRanks(cloud)
        const after = neighborRanks(scaleToSpacing(cloud, 2))
        expect(after).toEqual(before)
    })

    it('recenters the cloud onto its own centroid', () => {
        const cloud = spiralCloud(80, 11).map(([x, y, z]): Vec3 => [
            x + 500,
            y - 300,
            z + 42,
        ]) // off-center
        const out = scaleToSpacing(cloud, 5)
        let cx = 0,
            cy = 0,
            cz = 0
        for (const [x, y, z] of out) {
            cx += x
            cy += y
            cz += z
        }
        cx /= out.length
        cy /= out.length
        cz /= out.length
        expect(cx).toBeCloseTo(0, 6)
        expect(cy).toBeCloseTo(0, 6)
        expect(cz).toBeCloseTo(0, 6)
    })

    it('never mutates the input array', () => {
        const cloud = spiralCloud(30, 5)
        const snapshot = cloud.map((p): Vec3 => [p[0], p[1], p[2]])
        scaleToSpacing(cloud, 100)
        expect(cloud).toEqual(snapshot)
    })
})

// ---- scaleToSpacing: degenerate inputs ---------------------------------------------------------

describe('scaleToSpacing — degenerate inputs stay finite', () => {
    it('returns an empty array for an empty cloud', () => {
        expect(scaleToSpacing([], 10)).toEqual([])
    })

    it('recenters a single point onto the origin without a target to hit', () => {
        expect(scaleToSpacing([[3, 4, 5]], 10)).toEqual([[0, 0, 0]])
    })

    it('does not divide by zero on a fully coincident cloud (and warns once — see Minor 2)', () => {
        const pts: Vec3[] = [
            [2, 2, 2],
            [2, 2, 2],
            [2, 2, 2],
        ]
        const warnings = captureWarnings(() => {
            const out = scaleToSpacing(pts, 10)
            for (const p of out) {
                expect(Number.isFinite(p[0])).toBe(true)
                expect(Number.isFinite(p[1])).toBe(true)
                expect(Number.isFinite(p[2])).toBe(true)
            }
        })
        // 100% coincident, target=10 > 0 -> the degenerate-majority guard fires exactly once.
        expect(warnings.length).toBe(1)
    })

    it('scrubs non-finite input coordinates WITHOUT collapsing the cloud (not just staying finite)', () => {
        // This exact fixture (2 of 3 points carry a NaN/Infinity coordinate — a MAJORITY) is pinned to
        // real numbers, not just checked for isFinite(). An isFinite()-only check is too weak to catch
        // the bug this test exists for: a prior version of `nearestDistance` that dropped `finite()`
        // scrubbing left `best` stuck at its initial `Infinity` for any point whose distance math ever
        // touched a NaN/Infinity coordinate (IEEE754: `d < best` is always false when `d` is NaN or when
        // both are Infinity, so a corrupt candidate can never WIN the "nearest" comparison — it just never
        // updates `best` away from Infinity either). With 2 of 3 points affected here, that Infinity lands
        // in the MEDIAN itself, sending `current` to Infinity and `scale` to `target/Infinity = 0` — and
        // `0` is still `Number.isFinite`, so the whole cloud silently collapsing onto `[0,0,0]` used to
        // pass an isFinite()-only version of this test undetected (bug caught in task-6 review).
        // Expected values are the real scrubbed-coordinate math (each NaN/Infinity component treated as 0
        // for BOTH the distance measurement and the final position, via respace.ts's per-call `finite()`)
        // worked by hand; a collapse regression produces [[0,0,0], [0,0,0], [0,0,0]] instead.
        const pts: Vec3[] = [
            [0, 0, 0],
            [NaN, 5, Infinity],
            [3, -Infinity, 1],
        ]
        const out = scaleToSpacing(pts, 10)
        const EXPECTED: Vec3[] = [
            [-3.16228, -5.27046, -1.05409],
            [-3.16228, 10.54093, -1.05409],
            [6.32456, -5.27046, 2.10819],
        ]
        for (let i = 0; i < out.length; i++) {
            for (let k = 0; k < 3; k++)
                expect(out[i][k]).toBeCloseTo(EXPECTED[i][k], 2)
        }
        // Belt-and-suspenders, independent of the exact pinned numbers: the cloud has REAL spread, not a
        // single collapsed point.
        const spread = Math.hypot(
            out[0][0] - out[1][0],
            out[0][1] - out[1][1],
            out[0][2] - out[1][2],
        )
        expect(spread).toBeGreaterThan(1)
    })

    it("one non-finite point among many well-formed ones doesn't poison the whole cloud's rescale", () => {
        // graphFit.ts's discipline ("a NaN/Infinity coordinate ... can never take the layout down")
        // applies here too — but in a MINORITY regime (1 of 50 = 2%), distinct from the majority-corrupt
        // fixture above: the median is robust to a single Infinity outlier (it only affects the sort
        // order at the very edge, never the middle), so this stays a genuine rescale even without needing
        // the majority case's collapse-prevention math to kick in.
        const cloud = spiralCloud(50, 8)
        const raw = measuredSpacing(cloud)
        const corrupted = cloud.map((p, i): Vec3 =>
            i === 7 ? [NaN, p[1], Infinity] : p,
        )
        const target = raw * 4 // far enough from `raw` that "still at raw spacing" is unambiguous
        const out = scaleToSpacing(corrupted, target)
        const wellFormed = out.filter((_, i) => i !== 7)
        for (const p of wellFormed) {
            expect(Number.isFinite(p[0])).toBe(true)
            expect(Number.isFinite(p[1])).toBe(true)
            expect(Number.isFinite(p[2])).toBe(true)
        }
        const achieved = measuredSpacing(wellFormed)
        expect(Math.abs(achieved - target) / target).toBeLessThan(0.15) // close to the TARGET...
        expect(Math.abs(achieved - raw) / raw).toBeGreaterThan(0.5) // ...and clearly not stuck at raw
    })

    it('falls back to scale=1 (recenter only) for a non-positive or non-finite target', () => {
        const cloud = spiralCloud(20, 6)
        const zero = scaleToSpacing(cloud, 0)
        const negative = scaleToSpacing(cloud, -5)
        const nan = scaleToSpacing(cloud, NaN)
        // All three should equal the plain recenter (scale=1): same as calling with target === current.
        const current = medianNearestNeighborDistance(cloud)
        const recentered = scaleToSpacing(cloud, current)
        for (let i = 0; i < cloud.length; i++) {
            expect(zero[i][0]).toBeCloseTo(recentered[i][0], 6)
            expect(negative[i][0]).toBeCloseTo(recentered[i][0], 6)
            expect(nan[i][0]).toBeCloseTo(recentered[i][0], 6)
        }
    })
})

// ---- scaleToSpacing: the degenerate-majority warning (Minor 2) --------------------------------

describe('scaleToSpacing — degenerate-majority warning', () => {
    /** 6 of 10 points (a majority) piled exactly on the origin, plus 4 well-spread, mutually distinct
     *  points far away — the median nearest-neighbour distance is dominated by the coincident majority
     *  (their own NN distance is 0), so `current` <= EPS even though the cloud isn't UNIFORMLY
     *  degenerate. Mirrors the review's own repro ("51% at origin -> median NN 0.000 -> scale 1.000"). */
    function coincidentMajorityCloud(): Vec3[] {
        const zeros: Vec3[] = Array.from({ length: 6 }, (): Vec3 => [0, 0, 0])
        const spread = spiralCloud(4, 50).map(([x, y, z]): Vec3 => [
            x + 500,
            y + 500,
            z + 500,
        ])
        return [...zeros, ...spread]
    }

    /** `n` points, `coincidentCount` of them piled at the origin, the rest a well-spread, mutually
     *  distinct cluster far away (so it can never accidentally coincide with the origin or with itself). */
    function majorityCloud(n: number, coincidentCount: number): Vec3[] {
        const coincident: Vec3[] = Array.from(
            { length: coincidentCount },
            (): Vec3 => [0, 0, 0],
        )
        const rest = spiralCloud(n - coincidentCount, 50).map(
            ([x, y, z]): Vec3 => [x + 5000, y + 5000, z + 5000],
        )
        return [...coincident, ...rest]
    }

    it('fires on a single call when the cloud is majority-coincident and a real target was requested (never throws)', () => {
        const cloud = coincidentMajorityCloud()
        let out: Vec3[] = []
        const warnings = captureWarnings(() => {
            out = scaleToSpacing(cloud, 25)
        })
        expect(warnings.length).toBe(1)
        expect(String(warnings[0][0])).toContain('scaleToSpacing')
        expect(String(warnings[0][0])).toContain('coincide')
        for (const p of out) {
            expect(Number.isFinite(p[0])).toBe(true)
            expect(Number.isFinite(p[1])).toBe(true)
            expect(Number.isFinite(p[2])).toBe(true)
        }
    })

    it('throttles to ONE warning per process across many repeated degenerate calls, not once per call', () => {
        // The bug this guards against: an uncached caller invoking scaleToSpacing every frame on a
        // genuinely degenerate graph would otherwise flood the console at frame rate (120 uncached calls
        // -> 120 warnings, per task-6 review round 2). This is deliberately NOT the same test as the one
        // above — that one only proves a SINGLE call warns; this one proves REPEATED calls don't re-warn.
        const cloud = coincidentMajorityCloud()
        const warnings = captureWarnings(() => {
            for (let i = 0; i < 120; i++) scaleToSpacing(cloud, 25)
        })
        expect(warnings.length).toBe(1)
    })

    it('does not warn for a well-spaced cloud', () => {
        const cloud = spiralCloud(40, 10)
        const warnings = captureWarnings(() => {
            scaleToSpacing(cloud, 20)
        })
        expect(warnings.length).toBe(0)
    })

    it('does not warn when the target itself is invalid, even on a fully coincident cloud', () => {
        const cloud: Vec3[] = [
            [2, 2, 2],
            [2, 2, 2],
            [2, 2, 2],
        ]
        const warnings = captureWarnings(() => {
            scaleToSpacing(cloud, 0)
            resetSpacingWarningForTests() // each sub-check must be observed independently
            scaleToSpacing(cloud, -5)
            resetSpacingWarningForTests()
            scaleToSpacing(cloud, NaN)
        })
        expect(warnings.length).toBe(0)
    })

    it('the cliff is a STRICT majority, not half-or-more: 249/500 and exactly-half 250/500 stay silent, 251/500 fires', () => {
        // Pins the exact boundary the docstring claims and the review verified by hand (249/500 -> no
        // warn, 250/500 -> no warn, 251/500 -> warn at median NN 0.0000). "Half or more" was the ORIGINAL
        // (wrong) docstring wording — this test is what would fail if that wrong version were re-applied.
        resetSpacingWarningForTests()
        const w249 = captureWarnings(() => {
            scaleToSpacing(majorityCloud(500, 249), 10)
        })
        expect(w249.length).toBe(0)

        resetSpacingWarningForTests()
        const w250 = captureWarnings(() => {
            scaleToSpacing(majorityCloud(500, 250), 10)
        })
        expect(w250.length).toBe(0) // EXACTLY half is not enough

        resetSpacingWarningForTests()
        const w251 = captureWarnings(() => {
            scaleToSpacing(majorityCloud(500, 251), 10)
        })
        expect(w251.length).toBe(1) // the first true (strict) majority
    })

    it('fires for a coincident majority far from the centroid, not just one sitting on it', () => {
        // The ORIGINAL (wrong) docstring said the cloud "sits exactly on its own centroid" — this fixture
        // is the review's own repro shape: a large coincident cluster nowhere near [0,0,0]. Coincidence
        // ANYWHERE triggers this, not specifically coincidence AT the centroid.
        const cluster: Vec3[] = Array.from({ length: 300 }, (): Vec3 => [
            9999, 9999, 9999,
        ])
        const rest = spiralCloud(50, 20) // near the origin — nowhere near the cluster, and nowhere near
        // the overall centroid either, which sits somewhere between them
        const cloud = [...cluster, ...rest]
        const warnings = captureWarnings(() => {
            scaleToSpacing(cloud, 10)
        })
        expect(warnings.length).toBe(1)
    })
})

// ---- cloneVec3Array -------------------------------------------------------------------------

describe('cloneVec3Array', () => {
    it('returns an independent copy: fresh outer array, fresh inner tuples', () => {
        const original: Vec3[] = [
            [1, 2, 3],
            [4, 5, 6],
        ]
        const copy = cloneVec3Array(original)
        expect(copy).toEqual(original)
        expect(copy).not.toBe(original)
        expect(copy[0]).not.toBe(original[0])
        ;(copy[0] as [number, number, number])[0] = 999
        expect(original[0][0]).toBe(1) // the source is untouched by mutating the copy
    })
})

// ---- signature-keyed memo -----------------------------------------------------------------------

describe('createSpacingCache', () => {
    it('returns an independent copy on every call, never the stored reference (compute not called again on a hit)', () => {
        let calls = 0
        const cache = createSpacingCache<Vec3[]>(cloneVec3Array)
        const compute = () => {
            calls++
            return scaleToSpacing(spiralCloud(10), 5)
        }
        const first = cache.getOrCompute('sig-a', compute)
        const second = cache.getOrCompute('sig-a', compute)
        expect(second).toEqual(first) // same values...
        expect(second).not.toBe(first) // ...but never the same reference (see task-6 review, Minor 3)
        expect(calls).toBe(1) // still only computed once
    })

    it('mutating a returned array does NOT corrupt a later hit under the same signature', () => {
        // The regression this cache exists to prevent: a caller (the 2D<->3D morph, per the task-6
        // review) lerps positions IN PLACE every frame. If getOrCompute ever handed out its own stored
        // reference, that mutation would permanently corrupt every future hit under this signature.
        const cache = createSpacingCache<Vec3[]>(cloneVec3Array)
        const compute = () => scaleToSpacing(spiralCloud(10), 5)
        const first = cache.getOrCompute('sig-a', compute)
        ;(first[0] as [number, number, number])[0] = -9999
        ;(first[0] as [number, number, number])[1] = -9999
        ;(first[0] as [number, number, number])[2] = -9999
        const second = cache.getOrCompute('sig-a', compute)
        expect(second[0]).not.toEqual([-9999, -9999, -9999])
    })

    it("clones ON WRITE too: mutating compute()'s own retained array after storage does NOT corrupt the cache", () => {
        // The bug this guards against (task-6 review round 2): `cache.set(sig, value)` used to store
        // compute()'s return value directly, uncloned. If the CALLER of compute() also kept a reference
        // to that same array (realistic — compute() is often a closure over data the caller already
        // owns) and mutated it AFTER the cache had stored it, the mutation leaked straight into the
        // cache, because the stored value and the caller's retained value were the literal same object.
        // The review demonstrated this live: a later hit returned [-999,5,5] instead of [5,5,5].
        const cache = createSpacingCache<Vec3[]>(cloneVec3Array)
        const retained: Vec3[] = [[5, 5, 5]]
        cache.getOrCompute('sig-a', () => retained) // compute() hands back `retained` itself, not a copy
        ;(retained[0] as [number, number, number])[0] = -999 // the CALLER mutates its own retained array
        const hit = cache.getOrCompute('sig-a', () => {
            throw new Error('must be a cache hit, not a recompute')
        })
        expect(hit).toEqual([[5, 5, 5]]) // NOT corrupted by the external mutation of `retained`
    })

    it('recomputes for a changed signature', () => {
        let calls = 0
        const cache = createSpacingCache<Vec3[]>(cloneVec3Array)
        const a = cache.getOrCompute('sig-a', () => {
            calls++
            return [[1, 1, 1]]
        })
        const b = cache.getOrCompute('sig-b', () => {
            calls++
            return [[2, 2, 2]]
        })
        expect(calls).toBe(2)
        expect(a).not.toEqual(b)
        // Re-visiting "sig-a" is still a hit after a different signature was inserted.
        const aAgain = cache.getOrCompute('sig-a', () => {
            calls++
            return [[9, 9, 9]]
        })
        expect(aAgain).toEqual(a)
        expect(calls).toBe(2)
    })

    it('evicts the OLDEST entry once past the cap (FIFO, not LRU)', () => {
        const identity = (n: number) => n
        const cap = 3
        const cache = createSpacingCache<number>(identity, cap)
        cache.getOrCompute('s1', () => 1)
        cache.getOrCompute('s2', () => 2)
        cache.getOrCompute('s3', () => 3)
        // Touching "s1" again does NOT move it to the back — this is FIFO, not LRU.
        cache.getOrCompute('s1', () => -1)
        cache.getOrCompute('s4', () => 4) // pushes size to 4 -> evicts the oldest insertion ("s1")

        // Check the still-cached survivor FIRST: a hit never inserts, so this probe can't itself evict
        // anything and disturb what it's checking. (Probing the evicted key below is a genuine miss —
        // it re-inserts "s1", which would itself evict "s3" as a side effect, so it must run last.)
        let s2Calls = 0
        cache.getOrCompute('s2', () => {
            s2Calls++
            return 222
        }) // still cached: not evicted
        expect(s2Calls).toBe(0)

        let s1Calls = 0
        cache.getOrCompute('s1', () => {
            s1Calls++
            return 111
        }) // must recompute: evicted
        expect(s1Calls).toBe(1)
    })

    it('defaults its cap to SPACING_CACHE_MAX_ENTRIES', () => {
        const identity = (n: number) => n
        const cache = createSpacingCache<number>(identity)
        for (let i = 0; i < SPACING_CACHE_MAX_ENTRIES; i++)
            cache.getOrCompute(`s${i}`, () => i)
        // The first entry is still present right at the cap...
        let firstCalls = 0
        cache.getOrCompute('s0', () => {
            firstCalls++
            return -1
        })
        expect(firstCalls).toBe(0)
        // ...but one more insertion pushes it out.
        cache.getOrCompute('s-overflow', () => -2)
        let firstCallsAfter = 0
        cache.getOrCompute('s0', () => {
            firstCallsAfter++
            return -1
        })
        expect(firstCallsAfter).toBe(1)
    })
})
