import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { bismuthHome } from '../bismuthHome'
import { createError } from '../error'
import { workerAvailable } from '../memoryEmbed'
import { SPEECH_MODEL, SPEECH_WORKER_ARG, type SpeechReply } from './speechWorker'
import { VOICE_SAMPLE_RATE, type SpeechState } from './voiceTypes'

/** Speech to text, on this machine: OpenAI's Whisper small (q8, about 260 MB, downloaded once into
 *  `bismuthHome('models')`) run by transformers.js in a child process (`speechWorker.ts`) that exits
 *  after an idle spell, when core goes, and on dispose. Requests run one at a time. No audio leaves
 *  the machine. Server-only. */

const UNAVAILABLE = "speech to text isn't available on this computer"
const DEFAULT_IDLE_MS = 2 * 60 * 1000
/** The model is loaded from disk in seconds; a download that shows no progress this long has stalled. */
const READY_STALL_MS = 120_000
const RUN_TIMEOUT_MS = 180_000

const insideCompiledBinary = () => /\$bunfs|~BUN/.test(import.meta.dir)

/** A plain answer, never a crash: Intel Macs have no onnxruntime binding, and a compiled binary that
 *  is not the core sidecar cannot host the child. */
export function speechAvailable(
    env: { platform: string; arch: string; workerAvailable: () => boolean; off: boolean } = {
        platform: process.platform,
        arch: process.arch,
        workerAvailable,
        off: !!process.env.BISMUTH_SPEECH_OFF,
    },
): { ok: true } | { ok: false; reason: string } {
    // BISMUTH_SPEECH_OFF: the test preload sets it so no test reaches the real model child.
    if (env.off) return { ok: false, reason: UNAVAILABLE }
    if (env.platform === 'darwin' && env.arch !== 'arm64') return { ok: false, reason: UNAVAILABLE }
    if (env.arch !== 'arm64' && env.arch !== 'x64') return { ok: false, reason: UNAVAILABLE }
    if (!env.workerAvailable()) return { ok: false, reason: UNAVAILABLE }
    return { ok: true }
}

const defaultCommand = () =>
    insideCompiledBinary()
        ? [process.execPath, SPEECH_WORKER_ARG]
        : [process.execPath, 'run', join(import.meta.dir, 'speechWorker.ts'), SPEECH_WORKER_ARG]

const modelCached = (cacheDir: string) =>
    existsSync(join(cacheDir, SPEECH_MODEL, 'onnx', 'decoder_model_merged_quantized.onnx')) &&
    existsSync(join(cacheDir, SPEECH_MODEL, 'onnx', 'encoder_model_quantized.onnx'))

export type SpeechEngineOptions = {
    command?: string[]
    cacheDir?: string
    idleMs?: number
    readyStallMs?: number
    runTimeoutMs?: number
}
export type SpeechEngine = {
    /** One window of 16 kHz mono sound (at most 30 s). Serialised with every other call. */
    run(
        pcm: Int16Array,
        o?: { language?: string; signal?: AbortSignal; onDownload?: (p: number) => void },
    ): Promise<SpeechReply>
    alive(): boolean
    /** The child's pid while it runs. */
    pid(): number | undefined
    dispose(): void
}

type Child = {
    proc: ReturnType<typeof Bun.spawn>
    dead: boolean
    reason: string
    pending: Map<number, { resolve(r: SpeechReply): void; reject(e: Error): void }>
    onProgress: ((p: number) => void) | null
    wasCached: boolean
    shown: number
    onReady: { resolve(): void; reject(e: Error): void } | null
    exited: Promise<unknown>
}

const live = new Set<Child>()
let exitHook = false

export function createSpeechEngine(o: SpeechEngineOptions = {}): SpeechEngine {
    let child: Child | null = null
    /** The child that is still loading: `child` is only set once it is ready. */
    let loading: Child | null = null
    let idle: ReturnType<typeof setTimeout> | null = null
    let queue: Promise<unknown> = Promise.resolve()
    let nextId = 1

    const stop = (c: Child, why: string) => {
        if (!c.dead) {
            c.dead = true
            c.reason = why
            for (const p of c.pending.values()) p.reject(new Error(why))
            c.pending.clear()
            c.onReady?.reject(new Error(why))
        }
        live.delete(c)
        if (child === c) child = null
        try {
            ;(c.proc.stdin as { end(): void }).end()
        } catch {}
        c.proc.kill()
        const hard = setTimeout(() => c.proc.kill(9), 2000)
        ;(hard as { unref?: () => void }).unref?.()
        void c.proc.exited.then(() => clearTimeout(hard))
    }

    const spawn = async (onDownload?: (p: number) => void, retried = false, signal?: AbortSignal): Promise<Child> => {
        const cacheDir = o.cacheDir ?? bismuthHome('models')
        const proc = Bun.spawn(o.command ?? defaultCommand(), {
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'inherit',
            env: { ...process.env, BISMUTH_SPEECH_CACHE: cacheDir },
        })
        // The child never keeps core alive, and core exiting never orphans it.
        proc.unref()
        const c: Child = {
            proc,
            dead: false,
            reason: 'the speech process stopped',
            pending: new Map(),
            onProgress: onDownload ?? null,
            wasCached: modelCached(cacheDir),
            shown: -1,
            onReady: null,
            exited: proc.exited,
        }
        live.add(c)
        loading = c
        if (!exitHook) {
            exitHook = true
            process.on('exit', () => {
                for (const x of live) x.proc.kill()
            })
        }
        let stall: ReturnType<typeof setTimeout> | null = null
        const arm = () => {
            if (stall) clearTimeout(stall)
            stall = setTimeout(() => stop(c, 'the speech model did not become ready in time'), o.readyStallMs ?? READY_STALL_MS)
        }
        const ready = new Promise<void>((resolve, reject) => (c.onReady = { resolve, reject }))
        ready.catch(() => {})
        void c.exited.then(code => {
            c.dead = true
            stop(c, `the speech process exited (${code})`)
        })

        const onLine = (line: string) => {
            let m: { ready?: boolean; error?: string; progress?: number; id?: number } & Partial<SpeechReply>
            try {
                m = JSON.parse(line)
            } catch {
                return // stray output on the protocol channel
            }
            if (typeof m.progress === 'number') {
                arm()
                if (!c.wasCached && m.progress !== c.shown) c.onProgress?.((c.shown = m.progress))
                return
            }
            if (m.ready === true) return c.onReady?.resolve()
            if (m.ready === false) return c.onReady?.reject(new Error(m.error ?? 'the speech model failed to load'))
            const p = c.pending.get(m.id!)
            if (!p) return
            c.pending.delete(m.id!)
            if (m.error !== undefined) return p.reject(new Error(m.error))
            p.resolve({ text: m.text ?? '', language: m.language, noSpeech: !!m.noSpeech })
        }
        void (async () => {
            let buf = ''
            const dec = new TextDecoder()
            try {
                const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
                for (;;) {
                    const { done, value } = await reader.read()
                    if (done) break
                    buf += dec.decode(value, { stream: true })
                    let nl: number
                    while ((nl = buf.indexOf('\n')) >= 0) {
                        onLine(buf.slice(0, nl))
                        buf = buf.slice(nl + 1)
                    }
                }
            } catch {}
            stop(c, 'the speech process closed its output')
        })()

        arm()
        try {
            await ready
        } catch (err) {
            stop(c, (err as Error).message)
            const msg = (err as Error).message
            // A half-downloaded or damaged weights file stays on disk and fails every load. The error
            // names the .onnx file it could not read: drop the weights and fetch them again, once.
            if (signal?.aborted || msg === 'cancelled') throw new Error('cancelled')
            if (c.wasCached && !retried && /\.onnx/.test(msg)) {
                for (const f of ['decoder_model_merged_quantized.onnx', 'encoder_model_quantized.onnx'])
                    rmSync(join(cacheDir, SPEECH_MODEL, 'onnx', f), { force: true })
                return spawn(onDownload, true, signal)
            }
            throw new Error(
                c.wasCached
                    ? `couldn't load the speech model: ${msg}`
                    : `couldn't download the speech model, check your connection and try again (${msg})`,
            )
        } finally {
            if (loading === c) loading = null
            if (stall) clearTimeout(stall)
            c.onProgress = null
        }
        return c
    }

    const runOne = async (
        pcm: Int16Array,
        r: { language?: string; signal?: AbortSignal; onDownload?: (p: number) => void },
    ): Promise<SpeechReply> => {
        if (r.signal?.aborted) throw new Error('cancelled')
        if (idle) clearTimeout(idle)
        const onAbort = () => {
            const c = child ?? loading
            if (c) stop(c, 'cancelled')
        }
        r.signal?.addEventListener('abort', onAbort, { once: true })
        try {
            let c = child
            if (!c || c.dead) {
                c = child = await spawn(r.onDownload, false, r.signal)
                if (r.signal?.aborted) {
                    stop(c, 'cancelled')
                    throw new Error('cancelled')
                }
            }
            const cur = c
            const id = nextId++
            const reply = new Promise<SpeechReply>((resolve, reject) => cur.pending.set(id, { resolve, reject }))
            const timer = setTimeout(() => stop(cur, 'the speech process timed out'), o.runTimeoutMs ?? RUN_TIMEOUT_MS)
            try {
                const b64 = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64')
                const stdin = cur.proc.stdin as { write(s: string): unknown; flush(): unknown }
                stdin.write(JSON.stringify({ id, pcm: b64, language: r.language }) + '\n')
                stdin.flush()
                return await reply
            } catch (err) {
                if (r.signal?.aborted) throw new Error('cancelled')
                throw err
            } finally {
                clearTimeout(timer)
            }
        } finally {
            r.signal?.removeEventListener('abort', onAbort)
            if (child && !child.dead) {
                idle = setTimeout(() => child && stop(child, 'idle'), o.idleMs ?? DEFAULT_IDLE_MS)
                ;(idle as { unref?: () => void }).unref?.()
            }
        }
    }

    return {
        run(pcm, r = {}) {
            const next = queue.then(() => runOne(pcm, r))
            queue = next.catch(() => {})
            return next
        },
        alive: () => !!child && !child.dead,
        pid: () => child?.proc.pid,
        dispose() {
            if (idle) clearTimeout(idle)
            const c = child ?? loading
            if (c) stop(c, 'the speech process was disposed')
        },
    }
}

let shared: SpeechEngine | null = null
const sharedEngine = () => (shared ??= createSpeechEngine())

const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s)

let downloading: number | undefined
/** What the shared engine can do now, for the app to show. */
export const speechState = (): SpeechState => {
    const a = speechAvailable()
    return a.ok ? { ok: true, ...(downloading === undefined ? {} : { downloading }) } : a
}

/** The words of one phrase of 16 kHz mono sound, '' when it holds none. An empty phrase only gets the
 *  model ready, so the first real one does not wait for it. */
export async function hearPhrase(
    pcm: Int16Array,
    opts: { language?: string; signal?: AbortSignal; engine?: SpeechEngine } = {},
): Promise<string> {
    const a = speechAvailable()
    if (!opts.engine && !a.ok) throw createError('EINVAL', a.reason)
    try {
        const r = await (opts.engine ?? sharedEngine()).run(pcm.length ? pcm : new Int16Array(VOICE_SAMPLE_RATE / 10), {
            language: opts.language,
            signal: opts.signal,
            onDownload: p => (downloading = p),
        })
        return pcm.length && !r.noSpeech && hasWord(r.text) ? r.text : ''
    } finally {
        downloading = undefined
    }
}
