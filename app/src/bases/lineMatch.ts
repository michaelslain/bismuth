// Which line of an edited text is which line of the text before the edit. Pure.
//
// Lines that read the same cannot be told apart by their words, so each is followed by where it
// stands: the match keeps the order of the lines, keeps as many as it can, and among equal choices
// keeps a line beside the neighbours it had, the start and the end of the text among them. Where two choices are still equal, the line has no match:
// a caller that writes to a line must never write to its twin.

/** Past this many line pairs with nothing to hold on to between them, the lines are left unmatched. */
const MAX_PAIRS = 1_000_000

const NEIGHBOUR = 1
const weight = (line: string) => (line.trim() === '' ? 2 : 4)

/** For each line of `a`, its place in `b`, or `undefined` for a line that was changed, removed or could
 *  be either of two. */
export function matchLines(a: string[], b: string[]): (number | undefined)[] {
    // Equal choices of the lines to hold on to fall the other way when both texts are read backwards.
    const back = bestMatch([...a].reverse(), [...b].reverse()).reverse()
    return bestMatch(a, b).map((to, i) => (to !== undefined && back[i] === b.length - 1 - to ? to : undefined))
}

function bestMatch(a: string[], b: string[]): (number | undefined)[] {
    const out: (number | undefined)[] = a.map(() => undefined)
    // Ranges are [from, to). Each side of one touches a matched pair, or the edge of both texts.
    const work: [number, number, number, number][] = [[0, a.length, 0, b.length]]
    for (let range = work.pop(); range; range = work.pop()) {
        const [aFrom, aTo, bFrom, bTo] = range
        if (aFrom === aTo || bFrom === bTo) continue
        const anchors = uniquePairs(a, b, range)
        if (anchors.length === 0) {
            matchRange(a, b, range, out)
            continue
        }
        let [i, j] = [aFrom, bFrom]
        for (const [x, y] of anchors) {
            out[x] = y
            work.push([i, x, j, y])
            ;[i, j] = [x + 1, y + 1]
        }
        work.push([i, aTo, j, bTo])
    }
    return out
}

type Range = [aFrom: number, aTo: number, bFrom: number, bTo: number]

/** The lines that stand once in both ranges, as many as keep one order. */
function uniquePairs(a: string[], b: string[], [aFrom, aTo, bFrom, bTo]: Range): [number, number][] {
    const places = (all: string[], from: number, to: number) => {
        const once = new Map<string, number>()
        for (let i = from; i < to; i++) once.set(all[i], once.has(all[i]) ? -1 : i)
        return once
    }
    const inB = places(b, bFrom, bTo)
    const pairs: [number, number][] = []
    for (const [line, i] of places(a, aFrom, aTo)) {
        const j = inB.get(line) ?? -1
        if (i !== -1 && j !== -1 && line.trim() !== '') pairs.push([i, j])
    }
    pairs.sort((p, q) => p[0] - q[0])

    // The longest run of pairs that also rises in `b`.
    const tails: number[] = []
    const before: number[] = []
    pairs.forEach(([, j], n) => {
        let [lo, hi] = [0, tails.length]
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (pairs[tails[mid]][1] < j) lo = mid + 1
            else hi = mid
        }
        before[n] = lo > 0 ? tails[lo - 1] : -1
        tails[lo] = n
    })
    const run: [number, number][] = []
    for (let n = tails.at(-1) ?? -1; n !== -1; n = before[n]) run.push(pairs[n])
    return run.reverse()
}

/** The best scores of one range, by how many of its lines are taken from the front (or, `back`, from
 *  the end). `best`: any match of those lines. `ends`: one that matches the last two taken. */
function scores(a: string[], b: string[], [aFrom, aTo, bFrom, bTo]: Range, back: boolean) {
    const n = aTo - aFrom
    const w = bTo - bFrom + 1
    const best = new Int32Array((n + 1) * w)
    const ends = new Int32Array((n + 1) * w).fill(-1)
    ends[0] = 0
    for (let i = 1; i <= n; i++) {
        const line = a[back ? aTo - i : aFrom + i - 1]
        for (let j = 1; j < w; j++) {
            const at = i * w + j
            if (line === b[back ? bTo - j : bFrom + j - 1]) {
                const prev = at - w - 1
                const beside = ends[prev] === -1 ? 0 : ends[prev] + NEIGHBOUR
                ends[at] = weight(line) + Math.max(best[prev], beside)
            }
            best[at] = Math.max(best[at - w], best[at - 1], ends[at])
        }
    }
    return { best, ends }
}

/** Match the lines of one range that have the same place in every best match of it. */
function matchRange(a: string[], b: string[], range: Range, out: (number | undefined)[]): void {
    const [aFrom, aTo, bFrom, bTo] = range
    const n = aTo - aFrom
    const m = bTo - bFrom
    if (n * m > MAX_PAIRS) return
    const w = m + 1
    const front = scores(a, b, range, false)
    const back = scores(a, b, range, true)
    for (let i = 0; i < n; i++) {
        const line = a[aFrom + i]
        // The best score with this line unmatched, then with it matched to each of its twins.
        let top = 0
        for (let j = 0; j <= m; j++)
            top = Math.max(top, front.best[i * w + j] + back.best[(n - i - 1) * w + m - j])
        let place: number | undefined
        for (let j = 0; j < m; j++) {
            if (line !== b[bFrom + j]) continue
            // Up to and with this pair from the front, and what follows it from the back.
            const upTo = front.ends[(i + 1) * w + j + 1]
            const rest = (n - i - 1) * w + m - j - 1
            const beside = back.ends[rest] === -1 ? 0 : back.ends[rest] + NEIGHBOUR
            const score = upTo + Math.max(back.best[rest], beside)
            if (score > top) [top, place] = [score, bFrom + j]
            else if (score === top) place = undefined
        }
        out[aFrom + i] = place
    }
}
