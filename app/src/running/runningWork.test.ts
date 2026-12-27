import { expect, test } from 'bun:test'
import type { TranscribeJobState } from '../../../core/src/transcribeJobTypes'
import { runningPercent, runningWords, runningWork } from './runningWork'

const none = { chats: [], transcriptions: [], merges: [], saves: [] }
const job = (file: string, state: TranscribeJobState['state'], ...status: ('queued' | 'done' | 'failed')[]): TranscribeJobState => ({
    file,
    state,
    pages: status.map((s, i) => ({ page: i + 1, status: s })),
    startedAt: 0,
    mathPending: [],
})

test('nothing running is an empty list', () => {
    expect(runningWork(none)).toEqual([])
})

test('each job names its thing and what a click opens', () => {
    const list = runningWork({
        chats: [{ content: '::chat:1', name: 'garden plan' }],
        transcriptions: [job('uni/lecture 4.pdf', 'running', 'done', 'failed', 'queued', 'queued')],
        merges: [{ file: 'thesis.pdf', done: 3, total: 8 }],
        saves: ['notes/roadmap.md'],
    })
    expect(list.map(runningWords)).toEqual(['merging thesis.pdf', 'transcribing lecture 4.pdf', 'chat working // garden plan', 'saving roadmap.md'])
    expect(list.map(j => j.open)).toEqual(['thesis.pdf', 'uni/lecture 4.pdf', '::chat:1', 'notes/roadmap.md'])
    expect(list.map(j => j.share)).toEqual([0.375, 0.5, undefined, undefined])
})

test('a job not counted yet has no share, and a finished one is left out', () => {
    const list = runningWork({ ...none, merges: [{ file: 'a.pdf', done: 0, total: 0 }], transcriptions: [job('b.pdf', 'running'), job('c.pdf', 'done', 'done')] })
    expect(list.map(j => [j.name, j.share])).toEqual([['a.pdf', undefined], ['b.pdf', undefined]])
})

test('a percent never says 100 before the end', () => {
    expect(runningPercent(0.999)).toBe('99%')
    expect(runningPercent(1)).toBe('100%')
})

test('a save of the ink on a pdf is the pdf, one row with a save of the pdf itself; a drawing is itself', () => {
    const rows = runningWork({ chats: [], transcriptions: [], merges: [], saves: ['a/thesis.pdf.draw', 'a/thesis.pdf', 'sketch.draw'] })
    expect(rows.map(r => r.open)).toEqual(['a/thesis.pdf', 'sketch.draw'])
})

test('one file read by the app and in a terminal at once is two rows, each its own', () => {
    const rows = runningWork({ ...none, transcriptions: [job('a.pdf', 'running', 'done'), { ...job('a.pdf', 'running', 'queued'), startedAt: 7 }] })
    expect(rows.map(r => [r.open, r.share])).toEqual([['a.pdf', 1], ['a.pdf', 0]])
    expect(new Set(rows.map(r => r.id)).size).toBe(2)
})
