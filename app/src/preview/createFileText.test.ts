import { test } from 'bun:test'
import { join } from 'node:path'
import { runCases } from '../drawing/_runCases'

test('a previewed file is read again when it changes on disk', async () => {
    await runCases(join(import.meta.dir, '_createFileTextCases.ts'))
}, 90_000)
