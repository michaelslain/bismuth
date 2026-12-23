import { test } from 'bun:test'
import { join } from 'node:path'
import { runCases } from '../drawing/_runCases'

test('a second contact does not disturb the stroke being drawn', async () => {
    await runCases(join(import.meta.dir, '_inkOverlayCases.ts'))
}, 90_000)
