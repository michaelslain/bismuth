import { expect, test } from 'bun:test'
import { parseTaskLine } from '../core/src/tasks'
import { benchTaskLines } from './benchNotes'

test('every synthetic task line carries dates core reads', () => {
    for (const line of benchTaskLines(3).trim().split('\n')) {
        const t = parseTaskLine(line, 'a.md', 1)!
        expect(t.due ?? t.scheduled ?? t.done).toBeTruthy()
        expect(t.description).not.toContain('[')
    }
    const first = parseTaskLine(benchTaskLines(3).split('\n')[0]!, 'a.md', 1)!
    expect([first.due, first.scheduled]).toEqual(['2026-04-15', '2026-05-23'])
})
