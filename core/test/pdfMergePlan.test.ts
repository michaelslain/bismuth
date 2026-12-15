// core/test/pdfMergePlan.test.ts — planMerge: a newer page is an old one only when the old page's writing
// is on it, wherever it sits; every other page of either version is kept. And planFromMatches.
import { describe, expect, test } from 'bun:test'
import { planFromMatches, planMerge, SAME_MIN, standOut, UNLIKE, type MergeEvidence, type MergeStep, type PageAnswer } from '../src/pdfMergePlan'

/** Pages named by letters: the same letter is the same page, `A'` is A written on, `_` is blank. */
function evidence(old: string[], next: string[]): MergeEvidence {
    const bare = (p: string) => p.replace(/'+$/, '')
    return {
        like: old.map(o => next.map(n => (o === '_' || bare(o) !== bare(n) ? 0.35 : o === n ? 0.95 : 0.8))),
        same: (i, j) => old[i] === next[j],
        added: (i, j) => (old[i] === next[j] ? 0.01 : 0.3),
        blankOld: old.map(p => p === '_'),
        blankNew: next.map(p => p === '_'),
    }
}
const show = (steps: MergeStep[]) =>
    steps.map(s =>
        s.kind === 'keep' ? `=${s.page}` : s.kind === 'update' ? `${s.page}>${s.from}` : s.kind === 'add' ? `+${s.from}` : `~${s.page}`,
    )
const plan = (old: string, next: string) => show(planMerge(evidence(old.split(' '), next.split(' '))))

describe('planMerge', () => {
    test('pages appended are added, pages written on are updated, the rest kept', () => {
        expect(plan('A B C', 'A B C D E')).toEqual(['=0', '=1', '=2', '+3', '+4'])
        expect(plan('A B C D', "X Y A B C' D Z")).toEqual(['+0', '+1', '=0', '=1', '2>4', '=3', '+6'])
        expect(plan('A B C', 'A X B C')).toEqual(['=0', '+1', '=1', '=2'])
    })

    test('a different page where an old one was never takes its place: both are kept', () => {
        expect(plan('A B C', 'A X C')).toEqual(['=0', '~1', '+1', '=2'])
        expect(plan('A B C D E', 'X D E F')).toEqual(['~0', '~1', '~2', '+0', '=3', '=4', '+3'])
    })

    test('a page the newer version lacks stays after the page it followed', () => {
        expect(plan('A B C D', 'A C D')).toEqual(['=0', '~1', '=2', '=3'])
        expect(plan('A B C', 'B C')).toEqual(['~0', '=1', '=2'])
    })

    test('a moved page is found at its new place, and the page now in its old place is not mistaken for it', () => {
        expect(plan('A B C D', 'A C D B')).toEqual(['=0', '=2', '=3', '=1'])
        // B moved to the end and X, Y written where it was; D left out
        expect(plan('A B C D E', "A X Y C E B'")).toEqual(['=0', '+1', '+2', '=2', '~3', '=4', '1>5'])
    })

    test('one page in common is enough, and pulls no other page with it', () => {
        expect(plan('A B C D', "X D' Y Z")).toEqual(['~0', '~1', '~2', '+0', '3>1', '+2', '+3'])
        expect(plan('A', 'A')).toEqual(['=0'])
    })

    test('nothing in common: every old page stays and the newer pages are added after them', () => {
        expect(plan('A B', 'X Y Z')).toEqual(['~0', '~1', '+0', '+1', '+2'])
    })

    test('two new pages alike one old page: the closer one takes it, the other is added', () => {
        const e = evidence(['A', 'B', 'C', 'D'], ['A', 'B', 'C', 'D', 'Z'])
        e.like[1]![4] = 0.9
        expect(show(planMerge(e))).toEqual(['=0', '=1', '=2', '=3', '+4'])
    })

    test('identical pages pair in page order', () => {
        const e = evidence(['A', 'B', 'C', 'D', 'E'], ['A', 'B', 'C', 'D', 'E'])
        for (const i of [1, 2]) for (const j of [1, 2]) e.like[i]![j] = 0.95
        expect(show(planMerge(e))).toEqual(['=0', '=1', '=2', '=3', '=4'])
    })

    test('copies of one form pair with themselves, though none stands out from the others', () => {
        const e = evidence(['F', 'F', 'F', 'A'], ['F', 'F', 'F', 'A'])
        expect(Math.max(...standOut(e.like, 4)[0]!)).toBeLessThan(SAME_MIN)
        expect(show(planMerge(e))).toEqual(['=0', '=1', '=2', '=3'])
        // nothing tells which F was left out: the ones beside a page that stayed keep their place
        expect(plan('F F F A', 'F F A X')).toEqual(['=0', '~1', '=2', '=3', '+3'])
    })

    test('copies pair by the pages around them, so one left out takes only its own marks along', () => {
        expect(plan('A F B F C F D', 'A B F C F D')).toEqual(['=0', '~1', '=2', '=3', '=4', '=5', '=6'])
        expect(plan('A F B F C F D', 'A F B C F D')).toEqual(['=0', '=1', '=2', '~3', '=4', '=5', '=6'])
        // the first or last page of the pdf
        expect(plan('F A F', 'A F')).toEqual(['~0', '=1', '=2'])
        expect(plan('F A F', 'F A')).toEqual(['=0', '=1', '~2'])
        // two forms, and a page written on between them
        expect(plan('A F G B F G C', "A G B' F C")).toEqual(['=0', '~1', '=2', '3>2', '=4', '~5', '=6'])
    })

    test('a copy beside a changed page goes by the neighbour that stayed', () => {
        expect(plan('A F X F B', 'A Y F B')).toEqual(['=0', '~1', '~2', '+1', '=3', '=4'])
        expect(plan('A F X F B', 'A F Y B')).toEqual(['=0', '=1', '~2', '~3', '+2', '=4'])
    })

    test('copies moved along with the page beside them follow it', () => {
        expect(plan('A F B F C', 'B F C A F')).toEqual(['=2', '=3', '=4', '=0', '=1'])
    })

    /** Pages of one form, `F` blank and `F:pq` filled in with pq: the form is found on any of them, and
     *  what is written on one only there. Other names are unlike each other. */
    const forms = (old: string, next: string) => {
        const o = old.split(' ')
        const n = next.split(' ')
        const like = o.map(a => n.map(b => (a === b || (a === 'F' && b[0] === 'F') ? 1 : a !== 'F' && b.startsWith(a) ? 0.95 : a[0] === 'F' && b[0] === 'F' ? 0.6 : 0.1)))
        return show(
            planMerge({
                like,
                same: (i, j) => o[i] === n[j],
                added: (i, j) => (o[i] === n[j] ? 0 : 1),
                blankOld: o.map(() => false),
                blankNew: n.map(() => false),
            }),
        )
    }

    test('a form filled in anew is written on a blank sheet, never over one filled in before', () => {
        expect(forms('A C F:xy F I F K M', 'A C F I F:pq K M')).toEqual(['=0', '=1', '~2', '=3', '=4', '5>4', '=6', '=7'])
    })

    test('a filled-in sheet never stands in for one filled in differently, though no blank one is there', () => {
        // the sheet written on with xy was left out of the newer version, and one written on with pq added
        expect(forms('A F:xy F:ab B', 'A F:ab F:pq B')).toEqual(['=0', '~1', '=2', '+2', '=3'])
        // the sheets moved: each still goes to the one holding its own writing
        expect(forms('A F:xy F:ab B', 'A F:abc F:xyz B')).toEqual(['=0', '2>1', '1>2', '=3'])
        // B' differs from the second B by almost nothing added, and is as like it as the first: it updates the first
        const e = evidence(['A', "B'", 'C'], ['A', 'B', 'B', 'C'])
        const added = e.added
        e.added = (i, j) => (i === 1 && j === 1 ? 0.01 : added(i, j))
        expect(show(planMerge(e))).toEqual(['=0', '=1', '+2', '=2'])
    })

    test('a filled-in sheet stays a neighbour the blank ones are told apart by', () => {
        expect(plan("A F G' F Q G B", "A G' F G B")).toEqual(['=0', '~1', '=2', '=3', '~4', '=5', '=6'])
    })

    test('a filled-in sheet with more written on it stays itself, though a blank one is left over', () => {
        expect(forms('A F F:xy C F D E G', 'A F F:xyz C D E G')).toEqual(['=0', '=1', '2>2', '=3', '~4', '=5', '=6', '=7'])
    })

    test('a sheet written on since goes to the copy between the same pages, not the first one left', () => {
        expect(forms('A C F I F K M', 'A C I F:pq K M')).toEqual(['=0', '=1', '~2', '=3', '4>3', '=5', '=6'])
    })

    test('a blank page takes only the blank one between the same neighbours', () => {
        expect(plan('A _ B', 'A _ B')).toEqual(['=0', '=1', '=2'])
        expect(plan('A _ B', 'A X _ B')).toEqual(['=0', '+1', '=1', '=2'])
        // a written page never takes its place: the reader may have drawn on it
        expect(plan('A _ B', 'A X B')).toEqual(['=0', '~1', '+1', '=2'])
        expect(plan('A _ B', 'A B')).toEqual(['=0', '~1', '=2'])
        expect(plan('A B', '_ A B')).toEqual(['+0', '=0', '=1'])
    })

    test('over random versions no page of either is lost, and an old page only ever meets itself', () => {
        let seed = 11
        const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), (seed >> 8) % n)
        for (let round = 0; round < 400; round++) {
            const old = Array.from({ length: 1 + rand(9) }, (_, i) => `p${i}`)
            const next = old.filter(() => rand(4) > 0).map(p => (rand(3) === 0 ? `${p}'` : p))
            for (let k = rand(4); k > 0; k--) next.splice(rand(next.length + 1), 0, `n${k}`)
            if (next.length > 1 && rand(2)) next.push(next.splice(rand(next.length), 1)[0]!)
            if (next.length === 0) next.push('n9')
            const steps = planMerge(evidence(old, next))
            expect(steps.flatMap(s => (s.kind === 'add' ? [] : [s.page])).sort((a, b) => a - b)).toEqual(old.map((_, i) => i))
            expect(steps.flatMap(s => (s.kind === 'only' ? [] : [s.from]))).toEqual(next.map((_, j) => j))
            for (const s of steps) {
                if (s.kind === 'keep' || s.kind === 'update') expect(next[s.from]!.replace("'", '')).toBe(old[s.page]!)
                if (s.kind === 'add') expect(next[s.from]!.startsWith('n')).toBe(true)
            }
        }
    })
})

describe('standOut', () => {
    test('pages that all look alike do not stand out, the very same drawing does', () => {
        // typed pages: every pair scores 0.7, the third one is the same page
        const out = standOut([[0.7, 0.72, 0.7], [0.7, 0.7, 0.71], [0.7, 0.7, 1]], 3)
        expect(out[0]![1]!).toBeLessThan(0.1)
        expect(out[2]![2]!).toBe(1)
    })

    test('two one-page pdfs are held against how alike unrelated pages are', () => {
        expect(standOut([[0.45]], 1)[0]![0]!).toBeLessThan(SAME_MIN)
        expect(standOut([[0.8]], 1)[0]![0]!).toBeGreaterThan(SAME_MIN)
    })
})

describe('standOut over a large table', () => {
    test('each score is held against the middle of the others in its row and column', () => {
        let seed = 5
        const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % 40 / 40
        const mid = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1]! : 0)
        for (const [rows, cols] of [[1, 1], [1, 4], [2, 2], [5, 3], [6, 9]] as const) {
            const like = Array.from({ length: rows }, () => Array.from({ length: cols }, rand))
            const out = standOut(like, cols)
            like.forEach((row, i) =>
                row.forEach((l, j) => {
                    const rest = Math.max(UNLIKE, mid(row.filter((_, k) => k !== j)), mid(like.filter((_, k) => k !== i).map(r => r[j]!)))
                    expect(out[i]![j]!).toBeCloseTo(rest >= 1 ? 0 : (l - rest) / (1 - rest), 9)
                }),
            )
        }
    })
})

describe('planFromMatches', () => {
    test('steps follow the newer version: unchanged is kept, changed updated, none added, unmatched old pages stay after the page they followed', () => {
        const answers: PageAnswer[] = [
            { old: 2, changed: false },
            { old: null, changed: false },
            { old: 0, changed: true },
        ]
        expect(show(planFromMatches(answers, 4))).toEqual(['=2', '~3', '+1', '0>2', '~1'])
    })

    test('nothing pairs by position: no match at all keeps every old page and adds every newer one', () => {
        expect(show(planFromMatches([{ old: null, changed: false }, { old: null, changed: false }], 2))).toEqual(['~0', '~1', '+0', '+1'])
    })

    test('an old page named twice, or one that does not exist, is refused rather than lost', () => {
        expect(() => planFromMatches([{ old: 0, changed: false }, { old: 0, changed: false }], 2)).toThrow('matched twice')
        expect(() => planFromMatches([{ old: 5, changed: false }], 2)).toThrow('no old page 5')
    })

    test('over random answers every old and every newer page appears exactly once and the newer order is kept', () => {
        let seed = 7
        const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n)
        for (let round = 0; round < 300; round++) {
            const oldCount = 1 + rand(9)
            const newCount = 1 + rand(9)
            const free = Array.from({ length: oldCount }, (_, i) => i)
            const answers: PageAnswer[] = Array.from({ length: newCount }, () => {
                const take = rand(3) > 0 && free.length > 0
                return { old: take ? free.splice(rand(free.length), 1)[0]! : null, changed: rand(2) === 1 }
            })
            const steps = planFromMatches(answers, oldCount)
            const olds = steps.flatMap(s => (s.kind === 'add' ? [] : [s.page])).sort((a, b) => a - b)
            expect(olds).toEqual(Array.from({ length: oldCount }, (_, i) => i))
            expect(steps.flatMap(s => (s.kind === 'only' ? [] : [s.from]))).toEqual(Array.from({ length: newCount }, (_, i) => i))
        }
    })
})
