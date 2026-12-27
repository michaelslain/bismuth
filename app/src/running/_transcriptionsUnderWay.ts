// Run by transcriptionsUnderWay.test.ts under Solid's browser build: a server event of a terminal's
// transcription, through serverVersion.ts, to the feed behind the running list.
import { createRoot } from 'solid-js'
import type { TranscribeJobState } from '../../../core/src/transcribeJobTypes'
import { start } from '../serverVersion'
import { createTranscriptionFeed } from './transcriptionsUnderWay'

const es = { close() {} } as { onmessage?: (e: { data: string }) => void; close(): void }
start({
    eventSourceFactory: () => es as unknown as EventSource,
    fetchVersion: async () => ({ version: 0 }),
    setIntervalFn: () => 0 as unknown as ReturnType<typeof setInterval>,
    clearIntervalFn: () => {},
})
const job: TranscribeJobState = { file: 'a.pdf', state: 'running', pages: [], startedAt: 1, mathPending: [] }
let running: TranscribeJobState[] = []
let asked = 0
await createRoot(async dispose => {
    const jobs = createTranscriptionFeed({ fetch: async () => (asked++, running), changed: () => 0 })
    await Bun.sleep(10)
    const idle = [asked, jobs().length]
    running = [job]
    es.onmessage!({ data: JSON.stringify({ version: 9, running: true }) })
    await Bun.sleep(10)
    const told = [asked, jobs().length]
    running = []
    await Bun.sleep(1100)
    const ended = jobs().length
    const then = asked
    await Bun.sleep(1100)
    console.log(JSON.stringify({ idle, told, ended, quiet: asked === then }))
    dispose()
})
process.exit(0)
