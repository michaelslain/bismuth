import { expect, test } from 'bun:test'
import { join } from 'node:path'

// Solid's effects run only in its browser build, so the feed runs in a child of its own.
test('the running list is asked for when a terminal begins a transcription, then until it ends', () => {
    const r = Bun.spawnSync([process.execPath, '--conditions=browser', join(import.meta.dir, '_transcriptionsUnderWay.ts')])
    expect(r.stderr.toString()).toBe('')
    expect(JSON.parse(r.stdout.toString())).toEqual({ idle: [1, 0], told: [2, 1], ended: 0, quiet: true })
})
