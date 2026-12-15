// core/test/liveWatchReal.test.ts
// The one live-watch test that needs the real fs.watch, so it runs in the gate's one-at-a-time
// watcher phase; the rest drive a fake watcher (liveWatch.test.ts) and run in parallel.
import { test, expect } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { watchLive } from '../src/liveWatch'
import { tempDir } from './tempDirs'
import { WATCH_TEST_TIMEOUT_MS } from './support/vaultEvents'

const tick = () => new Promise(r => setTimeout(r, 5))

test('with the real fs.watch, a write made the moment watchLive returns is reported', async () => {
    const root = tempDir('live-watch-')
    const got: (string | null)[] = []
    const w = watchLive(root, f => got.push(f))
    writeFileSync(join(root, 'b.md'), 'x')
    try {
        // The write is reported once the watcher's probe is delivered, which a busy FSEvents can
        // hold back for seconds; the deadline leaves the test's own timeout room to report.
        const deadline = Date.now() + WATCH_TEST_TIMEOUT_MS - 5000
        while (!got.includes('b.md') && Date.now() < deadline) await tick()
        expect(got).toContain('b.md')
    } finally {
        w.close()
    }
}, WATCH_TEST_TIMEOUT_MS)
