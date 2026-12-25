import { test } from 'bun:test'
import { join } from 'node:path'
import { runCases } from '../drawing/_runCases'

test('a sheet keeps its last edit through a close, a move and a delete', async () => {
    await runCases(join(import.meta.dir, '_sheetViewCases.ts'))
}, 90_000)
