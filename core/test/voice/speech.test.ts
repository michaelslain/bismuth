import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { downloadTracker } from '../../src/voice/speechWorker'
import { createSpeechEngine, hearPhrase, speechAvailable, type SpeechEngine } from '../../src/voice/speech'
import { tempDir } from '../tempDirs'

const FAKE = join(import.meta.dir, 'fakeSpeechWorker.ts')
const command = [process.execPath, 'run', FAKE]

/** A second of sound the fake model answers with words. */
const SOUND = new Int16Array(16_000).fill(900)
type RunOpts = { language?: string; signal?: AbortSignal; onDownload?: (p: number) => void }
const hear = (engine: SpeechEngine, o: RunOpts = {}) => engine.run(SOUND, o)

const engines: SpeechEngine[] = []
const envSet: string[] = []
const setEnv = (k: string, v: string) => {
    process.env[k] = v
    envSet.push(k)
}
function setup(o: { idleMs?: number } = {}) {
    const dir = tempDir('bismuth-speech-test-')
    const cacheDir = join(dir, 'models')
    mkdirSync(cacheDir)
    const engine = createSpeechEngine({ command, cacheDir, idleMs: o.idleMs ?? 60_000 })
    engines.push(engine)
    return { cacheDir, engine }
}
const alive = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}
async function until(f: () => boolean, ms = 5000) {
    const end = Date.now() + ms
    while (!f() && Date.now() < end) await Bun.sleep(25)
    return f()
}

afterEach(() => {
    for (const e of engines.splice(0)) e.dispose()
    for (const k of envSet.splice(0)) delete process.env[k]
})

describe('speechAvailable', () => {
    const base = { platform: 'darwin', arch: 'arm64', workerAvailable: () => true, off: false }
    const no = { ok: false, reason: "speech to text isn't available on this computer" }
    test('an Apple silicon Mac and a Linux x64 box can', () => {
        expect(speechAvailable(base)).toEqual({ ok: true })
        expect(speechAvailable({ ...base, platform: 'linux', arch: 'x64' })).toEqual({ ok: true })
    })
    test('an Intel Mac cannot', () => {
        expect(speechAvailable({ ...base, arch: 'x64' })).toEqual(no)
    })
    test('an unknown cpu cannot', () => {
        expect(speechAvailable({ ...base, platform: 'linux', arch: 'ia32' })).toEqual(no)
    })
    test('a compiled binary that is not the core sidecar cannot', () => {
        expect(speechAvailable({ ...base, workerAvailable: () => false })).toEqual(no)
    })
    test('BISMUTH_SPEECH_OFF turns it off, and the test preload sets it', () => {
        expect(speechAvailable({ ...base, off: true })).toEqual(no)
        expect(process.env.BISMUTH_SPEECH_OFF).toBe('1')
        expect(speechAvailable()).toEqual(no)
    })
})

describe('downloadTracker', () => {
    test('a bigger file joining the total never lowers the value, yet bytes moving still send', () => {
        let clock = 0
        const sent: number[] = []
        const t = downloadTracker(p => sent.push(p), () => clock, 500)
        t({ status: 'progress', file: 'a.onnx', loaded: 90, total: 100 })
        expect(sent).toEqual([0.9])
        clock = 600
        t({ status: 'progress', file: 'b.onnx', loaded: 10, total: 1000 }) // share falls to 0.09
        expect(sent).toEqual([0.9, 0.9])
        clock = 700
        t({ status: 'progress', file: 'b.onnx', loaded: 20, total: 1000 }) // inside the 500 ms spacing
        expect(sent.length).toBe(2)
        clock = 1300
        t({ status: 'progress', file: 'b.onnx', loaded: 30, total: 1000 })
        expect(sent).toEqual([0.9, 0.9, 0.9])
        t({ status: 'progress', file: 'b.onnx', loaded: 30, total: 1000 }) // no bytes moved: silent
        expect(sent.length).toBe(3)
    })

    test('json files and other statuses are ignored', () => {
        const sent: number[] = []
        const t = downloadTracker(p => sent.push(p))
        t({ status: 'progress', file: 'config.json', loaded: 1, total: 2 })
        t({ status: 'initiate', file: 'a.onnx' })
        expect(sent).toEqual([])
    })
})

describe('the model child', () => {
    test('progress messages that do not raise the value still keep a slow download alive', async () => {
        setEnv('FAKE_DOWNLOAD', '1')
        setEnv('FAKE_HEARTBEATS', '6')
        const dir = tempDir('bismuth-speech-test-')
        const cacheDir = join(dir, 'models')
        mkdirSync(cacheDir)
        // 6 beats 100 ms apart outlast the 300 ms stall window several times over.
        const engine = createSpeechEngine({ command, cacheDir, readyStallMs: 300 })
        engines.push(engine)
        const shown: number[] = []
        await hear(engine, { onDownload: p => shown.push(p) })
        expect(shown.filter(p => p === 0.5).length).toBe(1) // the same value is shown once
    })

    test('a damaged weights file is removed and fetched again, once', async () => {
        const { cacheDir, engine } = setup()
        const onnx = join(cacheDir, 'onnx-community/whisper-small/onnx')
        mkdirSync(onnx, { recursive: true })
        const decoder = join(onnx, 'decoder_model_merged_quantized.onnx')
        writeFileSync(decoder, 'half')
        writeFileSync(join(onnx, 'encoder_model_quantized.onnx'), 'x')
        setEnv('FAKE_BAD_FILE', decoder)
        setEnv('FAKE_DOWNLOAD', '1')
        const steps: number[] = []
        expect((await hear(engine, { onDownload: p => steps.push(p) })).text).toBe('win0')
        expect(existsSync(decoder)).toBe(false)
        expect(steps.length).toBeGreaterThan(0)
    })

    test('reports downloading progress only when the model is not cached yet', async () => {
        setEnv('FAKE_DOWNLOAD', '1')
        const fresh = setup()
        const steps: number[] = []
        await hear(fresh.engine, { onDownload: p => steps.push(p) })
        expect(steps.length).toBe(2)

        const cached = setup()
        const dir = join(cached.cacheDir, 'onnx-community/whisper-small/onnx')
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'decoder_model_merged_quantized.onnx'), 'x')
        writeFileSync(join(dir, 'encoder_model_quantized.onnx'), 'x')
        const steps2: number[] = []
        await hear(cached.engine, { onDownload: p => steps2.push(p) })
        expect(steps2).toEqual([])
    })

    test('a failed load says so plainly and the next try works', async () => {
        const { engine } = setup()
        setEnv('FAKE_FAIL', '1')
        await expect(hear(engine)).rejects.toThrow(/couldn't download the speech model/)
        expect(engine.alive()).toBe(false)
        delete process.env.FAKE_FAIL
        expect((await hear(engine)).text).toBe('win0')
    })

    test('an abort ends the run and leaves no child behind', async () => {
        setEnv('FAKE_SLOW', '5000')
        const { engine } = setup()
        const ac = new AbortController()
        const run = hear(engine, { signal: ac.signal })
        expect(await until(() => engine.alive())).toBe(true)
        const pid = engine.pid()!
        ac.abort()
        await expect(run).rejects.toThrow('cancelled')
        expect(engine.alive()).toBe(false)
        expect(await until(() => !alive(pid))).toBe(true)
    })

    test('an abort while queued behind another phrase never starts it', async () => {
        setEnv('FAKE_SLOW', '300')
        const { engine } = setup()
        const first = hear(engine)
        const ac = new AbortController()
        const second = hear(engine, { signal: ac.signal })
        ac.abort()
        await expect(second).rejects.toThrow('cancelled')
        expect((await first).text).toBe('win0')
    })

    test('it exits after an idle spell and a later request starts a fresh one', async () => {
        const { engine } = setup({ idleMs: 200 })
        await hear(engine)
        const pid = engine.pid()!
        expect(alive(pid)).toBe(true)
        expect(await until(() => !alive(pid))).toBe(true)
        expect(engine.alive()).toBe(false)
        expect((await hear(engine)).text).toBe('win0')
        expect(engine.pid()).not.toBe(pid)
    })

    test('dispose ends it', async () => {
        const { engine } = setup()
        await hear(engine)
        const pid = engine.pid()!
        engine.dispose()
        expect(await until(() => !alive(pid))).toBe(true)
    })

    test('an abort while the model is still loading ends the child at once', async () => {
        setEnv('FAKE_DOWNLOAD', '1')
        setEnv('FAKE_HEARTBEATS', '60') // about 6 s of loading
        const { engine } = setup()
        const ac = new AbortController()
        const t0 = Date.now()
        const run = hear(engine, { signal: ac.signal })
        await Bun.sleep(800)
        ac.abort()
        await expect(run).rejects.toThrow('cancelled')
        expect(Date.now() - t0).toBeLessThan(3000)
        expect(engine.alive()).toBe(false)
    })

    test('dispose while the model is still loading ends the child and the request', async () => {
        setEnv('FAKE_DOWNLOAD', '1')
        setEnv('FAKE_HEARTBEATS', '60')
        const { engine } = setup()
        const t0 = Date.now()
        const run = hear(engine)
        const settled = run.then(
            () => 'done',
            () => 'rejected',
        )
        await Bun.sleep(800)
        engine.dispose()
        expect(await settled).toBe('rejected')
        expect(Date.now() - t0).toBeLessThan(3000)
        expect(engine.alive()).toBe(false)
    })
})

describe('hearPhrase', () => {
    const loud = () => new Int16Array(16_000).fill(900)
    test('gives the words of each phrase, in the language asked for, and nothing for silence', async () => {
        const { engine } = setup()
        expect(await hearPhrase(new Int16Array(16_000), { engine })).toBe('')
        expect(await hearPhrase(loud(), { engine })).toBe('win0')
        expect(await hearPhrase(loud(), { engine, language: 'es' })).toBe('win1(es)')
    })

    test('an empty phrase starts the model and hears nothing', async () => {
        const { engine } = setup()
        expect(await hearPhrase(new Int16Array(0), { engine })).toBe('')
        expect(engine.alive()).toBe(true)
        expect(await hearPhrase(loud(), { engine })).toBe('win0')
    })
})
