import { expect, test } from 'bun:test'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJsonl } from './jsonl'
import { pool } from './pool'

test('pool runs every item with at most the given workers', async () => {
    let now = 0
    let peak = 0
    const seen: number[] = []
    await pool([1, 2, 3, 4, 5], 2, async x => {
        peak = Math.max(peak, ++now)
        await Bun.sleep(5)
        seen.push(x)
        now--
    })
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5])
    expect(peak).toBe(2)
})

test('readJsonl skips empty lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jsonl-'))
    writeFileSync(join(dir, 'a.jsonl'), '{"a":1}\n\n{"a":2}\n')
    expect(readJsonl<{ a: number }>(join(dir, 'a.jsonl'))).toEqual([{ a: 1 }, { a: 2 }])
    rmSync(dir, { recursive: true, force: true })
})
