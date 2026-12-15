// core/src/pdfMergePlan.ts
// Plan merging a newer version of a PDF into the one in the vault: which old page each newer page is
// (the same page scanned again, edited or not), which newer pages are new, and which old pages the
// newer version lacks. Pure: it takes how alike the pages are (pdfPageLikeness.ts) and returns
// the merged order.

/** One page of the merged PDF, in order. Page numbers are 0-based. Every page the newer version has
 *  takes its picture from the newer version; `page` names the old page whose marks (and, when kept,
 *  text) it takes. */
export type MergeStep =
    | { kind: 'keep'; page: number; from: number } // the same page, nothing written since: the newer picture, keeping the old page's text and marks
    | { kind: 'update'; page: number; from: number } // the same page written on: the newer picture and the old page's marks, its text read again
    | { kind: 'add'; from: number } // only the newer version has it
    | { kind: 'only'; page: number } // only the vault's copy has it: kept where it was

/** What matches the pages: how alike the pages' writing is (this module), or an agent backend reading both PDFs
 *  (pdfMergeAi.ts). */
export const MERGE_METHODS = ['algorithm', 'ai'] as const
export type MergeMethod = (typeof MERGE_METHODS)[number]

/** `v` as a method; anything else reads as the default, the algorithm. */
export const asMergeMethod = (v: unknown): MergeMethod => ((MERGE_METHODS as readonly unknown[]).includes(v) ? (v as MergeMethod) : 'algorithm')

/** How far a page must stand out from how alike unrelated pages are (`standOut`) to be the same page
 *  scanned again. Fit by `bench/pdfMergeFit.ts` on a 41-page scanned notebook, each page scanned again
 *  by simulation, and a real pair of versions (8 pages, 17 newer): different pages reach 0.21, and the
 *  same page starts at 0.36. One page falls under it, a single faint line the simulated scan cut
 *  through. Held out, three real pairs of versions, with pages moved, left out and written on, plan
 *  all 48 pages right. A page missed is added beside its old copy, so nothing is lost. */
export const SAME_MIN = 0.283
/** The middle score of two different handwritten pages, by the same bench: what a page is held against
 *  when the PDFs have too few other pages to show it. */
export const UNLIKE = 0.25
/** The added ink at which the same page counts as written on: the cut with the fewest pages on the wrong
 *  side between a 59-page notebook's pages scanned again by simulation and the same with one more line
 *  written on them. One rescan reads as written on (the edge of the page beneath showing as a dark band
 *  across the foot, 0.20) and one one-line page reads as untouched (0.05). */
export const ADDED_MIN = 0.091

/** Old pages the newer version has no counterpart for (not in `used`) stay after the page they followed:
 *  each becomes an `only` step spliced in after the step holding the old page before it. */
function placeOnly(steps: MergeStep[], used: ReadonlySet<number>, oldCount: number): void {
    const holds = (s: MergeStep, i: number) => s.kind !== 'add' && s.page === i
    for (let i = 0; i < oldCount; i++) {
        if (used.has(i)) continue
        const after = i === 0 ? -1 : steps.findIndex(s => holds(s, i - 1))
        steps.splice(after + 1, 0, { kind: 'only', page: i })
    }
}

/** What a matcher says of one newer page: the old page it is (0-based), or none, and whether it has
 *  anything the old page does not. */
export type PageAnswer = { old: number | null; changed: boolean }

/** The merged order from a matcher's answers, `answers[j]` being newer page j (pdfMergeAi.ts). The steps
 *  follow the newer version: a match unchanged is kept, changed is updated, none is added; every old page
 *  nobody matched stays after the page it followed. Nothing pairs by position. An answer that names an
 *  old page twice or one that does not exist throws: a page would be lost. */
export function planFromMatches(answers: PageAnswer[], oldCount: number): MergeStep[] {
    const used = new Set<number>()
    const steps: MergeStep[] = answers.map((a, j) => {
        if (a.old === null) return { kind: 'add', from: j }
        if (!Number.isInteger(a.old) || a.old < 0 || a.old >= oldCount) throw new Error(`no old page ${a.old} (there are ${oldCount})`)
        if (used.has(a.old)) throw new Error(`old page ${a.old} is matched twice`)
        used.add(a.old)
        return { kind: a.changed ? 'update' : 'keep', page: a.old, from: j }
    })
    placeOnly(steps, used, oldCount)
    return steps
}

/** For `values`, the middle one of those left without `v` (one of them), 0 when none is. */
function middleWithout(values: number[]): (v: number) => number {
    const s = Float64Array.from(values).sort()
    const mid = (s.length - 1) >> 1
    // leaving out one at or before the middle shifts the rest down a place
    return v => (s.length < 2 ? 0 : v <= s[mid]! ? s[mid + 1]! : s[mid]!)
}

/** `like[i][j]` (how much of old page i is found on new page j) as how far it stands out from what any
 *  two pages of these PDFs score: 0 for no more than the rest, 1 for the very same drawing. The rest is
 *  the middle score of the old page with the other new ones, or of the new page with the other old
 *  ones, whichever is higher, and never under `UNLIKE`: typed pages and slides on one template all
 *  look alike to a degree, and handwriting hardly does. */
export function standOut(like: number[][], newCount: number): number[][] {
    const down = Array.from({ length: newCount }, (_, j) => middleWithout(like.map(r => r[j]!)))
    return like.map(row => {
        const across = middleWithout(row)
        return row.map((l, j) => {
            const rest = Math.max(UNLIKE, across(l), down[j]!(l))
            return rest >= 1 ? 0 : (l - rest) / (1 - rest)
        })
    })
}

/** What `planMerge` goes by: how much of each old page is found on each new one, whether two are the very
 *  same drawing, the ink new page j has that old page i does not (asked only of pages that match), and
 *  which pages are blank. */
export type MergeEvidence = {
    like: number[][]
    same: (old: number, next: number) => boolean
    added: (old: number, next: number) => number
    blankOld: boolean[]
    blankNew: boolean[]
}

/** How well old page i and new page j sit between the same pages: `sides`, how many of their nearest
 *  paired neighbours are one pair, and `beside`, how many of those are right next to both. */
function neighbours(oldOf: (number | null)[], newOf: (number | null)[]): (i: number, j: number) => { sides: number; beside: number } {
    const oldCount = newOf.length
    const newCount = oldOf.length
    // each page's nearest paired page before and after it, as [old page, new page]; the ends count as paired
    const around = (of: (number | null)[], other: number, flip: boolean) => {
        const end = flip ? [other, of.length] : [of.length, other]
        const at = (k: number) => (flip ? [of[k]!, k] : [k, of[k]!])
        const before: number[][] = []
        const after: number[][] = new Array(of.length)
        let near = [-1, -1]
        for (let k = 0; k < of.length; k++) {
            before[k] = near
            if (of[k] !== null) near = at(k)
        }
        near = end
        for (let k = of.length - 1; k >= 0; k--) {
            after[k] = near
            if (of[k] !== null) near = at(k)
        }
        return { before, after }
    }
    const olds = around(newOf, newCount, false)
    const news = around(oldOf, oldCount, true)
    return (i, j) => {
        let sides = 0
        let beside = 0
        for (const [o, n] of [
            [olds.before[i]!, news.before[j]!],
            [olds.after[i]!, news.after[j]!],
        ] as const) {
            if (o[0] !== n[0] || o[1] !== n[1]) continue
            sides++
            if (Math.abs(o[0]! - i) === 1 && Math.abs(o[1]! - j) === 1) beside++
        }
        return { sides, beside }
    }
}

/** Pair the copies of one drawing (`twins[i]`: the new pages drawn exactly as old page i) by the pages
 *  around them, since nothing on them tells one from another: a copy goes where its nearest paired
 *  neighbour on each side went, then where the page right beside it did. Copies that still tie pair in
 *  page order. */
function pairTwins(twins: number[][], oldOf: (number | null)[], newOf: (number | null)[], pair: (i: number, j: number) => void): void {
    const near = neighbours(oldOf, newOf)
    const pairs: { i: number; j: number; sides: number; beside: number }[] = []
    twins.forEach((js, i) => {
        if (newOf[i] !== null) return
        for (const j of js) if (oldOf[j] === null) pairs.push({ i, j, ...near(i, j) })
    })
    pairs.sort((a, b) => b.sides - a.sides || b.beside - a.beside || a.i - b.i || a.j - b.j)
    for (const { i, j } of pairs) if (newOf[i] === null && oldOf[j] === null) pair(i, j)
}

/** The merged order, following the newer version. A new page is an old one only when that page's
 *  writing is found on it, wherever the page now sits. The very same drawing pairs first; copies of one
 *  form, which do not stand out from each other, by the pages around them (`pairTwins`) once the pages
 *  with no copy are paired, but for those that may be a copy written on. Pairs whose `standOut` is at least
 *  `sameMin` are taken closest first, one to one. A match is kept, or updated when it has
 *  `addedMin` or more new ink. Two pages never pair because of where they are, so a page the newer
 *  version left out keeps its picture and marks, and the page now in its place is added beside it.
 *  A blank old page is the one exception, having nothing to find or to lose: it pairs with the blank
 *  new page between the same neighbours. It never pairs with a written one: the reader may have drawn
 *  on it. */
export function planMerge(e: MergeEvidence, cuts: { sameMin?: number; addedMin?: number } = {}): MergeStep[] {
    const sameMin = cuts.sameMin ?? SAME_MIN
    const addedMin = cuts.addedMin ?? ADDED_MIN
    const oldCount = e.blankOld.length
    const newCount = e.blankNew.length
    const oldOf = new Array<number | null>(newCount).fill(null)
    const newOf = new Array<number | null>(oldCount).fill(null)
    const pair = (i: number, j: number) => {
        oldOf[j] = i
        newOf[i] = j
    }

    const twins = e.blankOld.map((blank, i) => (blank ? [] : [...oldOf.keys()].filter(j => e.same(i, j))))
    const twinsOfNew = new Array<number>(newCount).fill(0)
    for (const js of twins) for (const j of js) twinsOfNew[j]!++
    twins.forEach((js, i) => {
        if (js.length === 1 && twinsOfNew[js[0]!] === 1) pair(i, js[0]!)
    })
    const alike: { i: number; j: number; like: number }[] = []
    standOut(e.like, newCount).forEach((row, i) =>
        row.forEach((s, j) => {
            if (s >= sameMin && !e.blankOld[i] && !e.blankNew[j]) alike.push({ i, j, like: e.like[i]![j]! })
        }),
    )
    const pairAlike = (may: (i: number, j: number) => boolean) => {
        // equally alike, as a written-on page is to every blank copy of its form: the one between the same pages
        const near = neighbours(oldOf, newOf)
        const free = alike.filter(({ i, j }) => newOf[i] === null && oldOf[j] === null && may(i, j)).map(a => ({ ...a, ...near(a.i, a.j) }))
        free.sort((a, b) => b.like - a.like || b.sides - a.sides || b.beside - a.beside || a.i - b.i || a.j - b.j)
        for (const { i, j } of free) if (newOf[i] === null && oldOf[j] === null) pair(i, j)
    }
    const copyOld = (i: number) => twins[i]!.length > 0
    const copyNew = (j: number) => twinsOfNew[j]! > 0
    // Two filled-in sheets of one form are less alike than either is to the blank one, so a pair that is
    // closer still to a copy waits for the copies, unless what is written on the old page beyond the form
    // is found on the new one too.
    const ownInk = (i: number, j: number) => {
        const l = e.like[i]![j]!
        for (const a of alike) {
            if (newOf[a.i] !== null || oldOf[a.j] !== null || a.like <= l) continue
            if (a.i === i && copyNew(a.j)) return false
            if (a.j !== j || !copyOld(a.i)) continue
            const form = Math.max(...twins[a.i]!.map(t => e.like[i]![t]!))
            if (form >= 1 || (l - form) / (1 - form) < sameMin) return false
        }
        return true
    }
    // Another sheet of the same form that the old page is found on as well, paired or not, shows how much of
    // it is the form: a pair that would update the old page must hold its own writing beyond that, or a
    // filled-in sheet would stand in for another one filled in differently. One that keeps it loses nothing.
    const ownWriting = (i: number, j: number) => {
        if (e.added(i, j) < addedMin) return true
        const l = e.like[i]![j]!
        let form = 0
        for (const a of alike) if (a.i === i && a.j !== j && a.like <= l) form = Math.max(form, a.like)
        // all of the old page is there: a sheet with nothing on it but the form loses nothing
        return form === 0 || l >= 1 || (l - form) / (1 - form) >= sameMin
    }
    pairAlike((i, j) => !copyOld(i) && !copyNew(j) && ownInk(i, j) && ownWriting(i, j))
    pairTwins(twins, oldOf, newOf, pair)
    // a copy left over may be the page a newer one was written on
    pairAlike(ownWriting)

    // blank with blank, between the new pages its nearest matched neighbours are
    for (let i = 0; i < oldCount; i++) {
        if (!e.blankOld[i] || newOf[i] !== null) continue
        const before = newOf.slice(0, i).findLast(j => j !== null) ?? -1
        const after = newOf.slice(i + 1).find(j => j !== null) ?? newCount
        for (let j = before + 1; j < after; j++)
            if (e.blankNew[j] && oldOf[j] === null) {
                pair(i, j)
                break
            }
    }

    const steps: MergeStep[] = oldOf.map((i, j) =>
        i === null ? { kind: 'add', from: j } : { kind: e.added(i, j) < addedMin ? 'keep' : 'update', page: i, from: j },
    )
    placeOnly(steps, new Set(oldOf.filter(i => i !== null)), oldCount)
    return steps
}
