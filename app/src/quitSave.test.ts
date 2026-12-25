import { test } from 'bun:test'
import { join } from 'node:path'
import { runCases } from './drawing/_runCases'

test('a window about to quit saves everything before it answers', async () => {
    await runCases(join(import.meta.dir, '_quitSaveCases.ts'))
}, 30_000)

test('a value half typed in an input is saved, a name is left alone', async () => {
    await runCases(join(import.meta.dir, '_quitTypingCases.ts'))
}, 30_000)

test('a note keeps what was still being typed when the window goes', async () => {
    await runCases(join(import.meta.dir, '_quitNoteCases.ts'))
}, 30_000)
