import { test, expect } from 'bun:test'
import { taskKey } from './taskChipKeys'
import type { Row } from '../../../core/src/bases/types'

test('a task key is its file path and line', () => {
    const row = { file: { path: 'Sprint.md' }, note: { line: 7 } } as unknown as Row
    expect(taskKey(row)).toBe('Sprint.md:7')
})

test('two tasks stored in one base have keys of their own', () => {
    const at = (index: number) => ({ file: { path: 'Tasks.base.jsonl' }, index, note: {} }) as unknown as Row
    expect(taskKey(at(0))).not.toBe(taskKey(at(1)))
})
