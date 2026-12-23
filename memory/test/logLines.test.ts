import { expect, test } from 'bun:test'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { linesOf } from '../src/logLines'
import { tempDir } from './tempDirs'

test('linesOf gives the lines split() would, across piece edges and split characters', () => {
    const dir = tempDir('log-lines-')
    try {
        const file = join(dir, 'a.jsonl')
        const long = 'é'.repeat(700_000) // 1.4 MB: wider than one piece, and a character straddles the edge
        for (const lines of [['a', '', 'b'], [`x${long}`, 'tail'], ['one', long, long, '']]) {
            writeFileSync(file, lines.join('\n'))
            const want = lines.at(-1) === '' ? lines.slice(0, -1) : lines
            const got = [...linesOf(file)]
            expect(got.length).toBe(want.length)
            expect(got.every((l, i) => l === want[i])).toBe(true)
        }
        writeFileSync(file, '')
        expect([...linesOf(file)]).toEqual([])
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
