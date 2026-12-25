import { test } from 'bun:test'
import { join } from 'node:path'
import { runCases } from '../drawing/_runCases'

test("an image's tags are kept through a move, landed or refused", async () => {
    await runCases(join(import.meta.dir, '_companionMoveCases.ts'))
}, 90_000)
