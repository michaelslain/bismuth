import { describe, expect, test } from 'bun:test'
import type { MergeStep } from '../../../core/src/pdfMergePlan'
import { mergeSummary, stagedOfPlan } from './mergeLayout'

const steps: MergeStep[] = [
    { kind: 'keep', page: 0, from: 0 },
    { kind: 'update', page: 1, from: 1 },
    { kind: 'only', page: 2 },
    { kind: 'add', from: 2 },
]

describe('stagedOfPlan', () => {
    test('a kept page keeps its text, an updated one only its marks, an added one neither', () => {
        expect(stagedOfPlan(steps)).toEqual([
            { key: 'w0', kind: 'with', from: 0, marksOf: 0, textOf: 0 },
            { key: 'w1', kind: 'with', from: 1, marksOf: 1 },
            { key: 'p2', kind: 'page', at: 2 },
            { key: 'w2', kind: 'with', from: 2 },
        ])
    })
})

describe('mergeSummary', () => {
    test('counts the updated and the new pages the sorter holds', () => {
        expect(mergeSummary('v2.pdf', true, stagedOfPlan(steps))).toBe('merging v2.pdf // 1 updated // 1 new')
        expect(mergeSummary('v2.pdf', false, stagedOfPlan([{ kind: 'add', from: 0 }]))).toBe(
            'merging v2.pdf // no page matched, added at the end // 0 updated // 1 new',
        )
    })
})
