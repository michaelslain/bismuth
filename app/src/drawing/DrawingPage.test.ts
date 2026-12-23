import { test } from 'bun:test'
import { join } from 'node:path'
import { runCases } from './_runCases'

test('a .draw page saves before a move or unload, retries, and keeps outside changes', async () => {
    await runCases(join(import.meta.dir, '_drawingPageCases.ts'))
}, 90_000)
