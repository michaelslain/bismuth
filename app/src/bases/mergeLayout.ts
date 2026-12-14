// app/src/bases/mergeLayout.ts
// What a merge plan lays out in the page sorter, and what the head says about it: the staged pages a
// plan's steps make, and the `merging …` summary.
import type { MergeStep } from '../../../core/src/pdfMergePlan'
import type { Staged } from './book/saveBookRows'

/** The sorter's pages for a plan, in the plan's order. */
export function stagedOfPlan(steps: MergeStep[]): Staged[] {
    return steps.map(s =>
        s.kind === 'only'
            ? { key: `p${s.page}`, kind: 'page' as const, at: s.page }
            : s.kind === 'add'
              ? { key: `w${s.from}`, kind: 'with' as const, from: s.from }
              : // a kept page is the same page with nothing new on it: it keeps its text too
                { key: `w${s.from}`, kind: 'with' as const, from: s.from, marksOf: s.page, ...(s.kind === 'keep' ? { textOf: s.page } : {}) },
    )
}

/** `merging v2.pdf // 1 updated // 2 new`; `matched` false adds that no page matched. */
export function mergeSummary(name: string, matched: boolean, staged: Staged[]): string {
    const updated = staged.filter(st => st.kind === 'with' && st.marksOf !== undefined && st.textOf === undefined).length
    const added = staged.filter(st => st.kind === 'with' && st.marksOf === undefined).length
    return `merging ${name}${matched ? '' : ' // no page matched, added at the end'} // ${updated} updated // ${added} new`
}
