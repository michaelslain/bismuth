import { writeSync } from 'node:fs'
import { Writable } from 'node:stream'

/**
 * Give the test process plain, synchronous `process.stdout` and `process.stderr` streams.
 *
 * Bun's own streams each register a poll on the event loop the first time anything reads the property.
 * That is often not a test: `node:assert` reads `process.stderr` to look for colour support, and the
 * mail libraries load it. Under `bun test --isolate` (so in every --parallel worker) a finished file's
 * streams are garbage collected while a later file runs. Bun before 1.4.3 releases such a poll from the
 * wrong event loop when the collection lands inside `Bun.spawnSync` (oven-sh/bun#34069), and a later
 * spawnSync in that worker then waits for its child at 100% CPU forever, past any test timeout. These
 * streams hold no poll.
 *
 * It must be an assignment: `Object.defineProperty` and `delete` create Bun's stream first.
 */
export function usePlainStdio(): void {
    const proc = process as unknown as Record<'stdout' | 'stderr', Writable>
    proc.stdout = plainStream(1)
    proc.stderr = plainStream(2)
}

function plainStream(fd: number): Writable {
    const stream = new Writable({
        write(chunk, _encoding, done) {
            try {
                writeSync(fd, chunk)
                done()
            } catch (e) {
                done(e as Error)
            }
        },
    })
    return Object.assign(stream, { fd, isTTY: false })
}
