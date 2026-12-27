// A real `bismuth transcribe` process and a real server on the same vault: the app's list of what is
// running shows the run, its pages move, and it goes when the run ends or is killed. The on-device
// reader is a shell script that waits for a file before it answers each page.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../core/src/server'
import { readRunRecords } from '../../core/src/runRegistry'
import { resetTerminalTranscriptions } from '../../core/src/terminalTranscriptions'
import type { TranscribeJobState } from '../../core/src/transcribeJobTypes'
import { pdfOfWidths } from '../../core/test/pdfFixtures'
import { tempDir } from '../../core/test/tempDirs'
import { isolateCliEnv } from './cliHarness'

isolateCliEnv()
afterEach(resetTerminalTranscriptions)

const CLI = join(import.meta.dir, '../src/index.ts')

async function setUp() {
    const vault = tempDir('transcribe-shown-')
    const gates = tempDir('transcribe-gates-')
    writeFileSync(join(vault, 'a.pdf'), await pdfOfWidths([100, 100, 100, 100]))
    const helper = join(gates, 'vision.sh')
    // vision.sh <file> [--pages <n>]: with no pages it is asked for the whole file, and never answers
    writeFileSync(helper, `#!/bin/sh\nwhile [ ! -e "${gates}/\${3:-all}" ]; do sleep 0.02; done\necho "[{\\"page\\":$3,\\"text\\":\\"words $3\\",\\"confidence\\":0.9}]"\n`)
    chmodSync(helper, 0o755)
    const run = (file: string) =>
        Bun.spawn([process.execPath, 'run', CLI, 'transcribe', file, '--engine', 'on-device', '--vault', vault], {
            stdout: 'pipe',
            stderr: 'pipe',
            env: { ...process.env, BISMUTH_VISION_PATH: helper },
        })
    const serve = () => {
        const server = createServer({ vault, port: 0 })
        const token = readRunRecords().find(r => r.vault === vault)!.token!
        const at = (path: string) => fetch(`http://localhost:${server.port}${path}`, { headers: { 'X-Bismuth-Token': token } })
        const jobs = async () => (await (await at('/transcribe/jobs')).json()) as TranscribeJobState[]
        const until = async (ok: (list: TranscribeJobState[]) => boolean, ms = 15_000) => {
            let list = await jobs()
            for (const t = Date.now(); !ok(list) && Date.now() - t < ms; list = await jobs()) await Bun.sleep(30)
            expect(ok(list) ? 'as awaited' : list).toBe('as awaited')
            return list
        }
        return { server, at, until }
    }
    return { vault, open: (n: number) => writeFileSync(join(gates, String(n)), ''), run, serve }
}
const done = (list: TranscribeJobState[]) => list[0]?.pages.filter(p => p.status === 'done').length

test.skipIf(process.platform === 'win32')('a transcription in a terminal is listed, its pages move, and it leaves when it ends', async () => {
    const { open, run, serve } = await setUp()
    const { server, at, until } = serve()
    const proc = run('./a.pdf')
    try {
        // the app is told that there is something to look at, though the vault has not changed
        const events = (await at('/events')).body!.getReader()
        const told = (async () => {
            const dec = new TextDecoder()
            for (let text = ''; ; ) {
                const { value, done: over } = await events.read()
                if (over) return text
                text += dec.decode(value)
                if (text.includes('"running":true')) return 'told'
            }
        })()
        const [job] = await until(l => l.length === 1 && l[0].pages.length === 4)
        expect(job.file).toBe('a.pdf')
        expect(await told).toBe('told')
        await events.cancel()
        open(1)
        await until(l => done(l) === 1)
        open(2)
        await until(l => done(l) === 2)
        open(3)
        open(4)
        expect({ code: await proc.exited, err: await new Response(proc.stderr).text() }).toEqual({ code: 0, err: '' })
        // it said so itself before it ended: nothing waits for the pid to be noticed gone
        await until(l => l.length === 0, 0)
    } finally {
        proc.kill(9)
        server.stop(true)
    }
}, 30_000)

test.skipIf(process.platform === 'win32')('a killed one leaves the list, and an app opened after the start still lists a run', async () => {
    const { run, serve } = await setUp()
    const proc = run('a.pdf')
    // the run began with no app there: it is heard at its next beat
    await Bun.sleep(1000)
    const { server, until } = serve()
    try {
        await until(l => l.length === 1)
        proc.kill(9)
        await proc.exited
        await until(l => l.length === 0, 0)
    } finally {
        proc.kill(9)
        server.stop(true)
    }
}, 30_000)
