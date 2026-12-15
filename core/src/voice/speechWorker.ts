import { writeSync } from 'node:fs'
import { watchParent } from '../ownerWatch'

/** The child process that holds the speech model (OpenAI's Whisper small, q8). Like `embedWorker`,
 *  the model lives out here because freeing it in-process does not give the memory back; a process
 *  that exits does. Protocol: newline-delimited JSON on stdin/stdout.
 *    child → parent  {progress}                    0..1 of the model download, while it loads
 *                    {ready:true}                  the model is loaded
 *                    {ready:false, error}          and exit(1), if it could not load
 *    parent → child  {id, pcm, language?}          pcm = base64 of 16 kHz mono s16le, at most 30 s
 *    child → parent  {id, text, language?, noSpeech}
 *                    {id, error}
 *  stdin closing (parent exit, crash, dispose) ends the process, and so does the parent changing.
 *  THIS FILE MUST NOT STATICALLY IMPORT THE MODEL PACKAGE: it is reachable from core boot via
 *  `embedWorkerBoot`; the one `import('@huggingface/transformers')` below is literal and dynamic. */

export const SPEECH_MODEL = 'onnx-community/whisper-small'
/** The argv marker the compiled sidecar is re-executed with (see `embedWorkerBoot`). */
export const SPEECH_WORKER_ARG = '--bismuth-speech-worker'
/** Whisper's published threshold: a `<|nocaptions|>` probability above this means no speech. */
export const NO_SPEECH_THRESHOLD = 0.6

export type SpeechRequest = { id: number; pcm: string; language?: string }
export type SpeechReply = { text: string; language?: string; noSpeech: boolean }
export type SpeechRunner = {
    run(samples: Float32Array, language?: string): Promise<SpeechReply>
    dispose(): Promise<void> | void
}
export type SpeechLoader = (cacheDir: string, onProgress: (p: number) => void) => Promise<SpeechRunner>

export type DownloadEvent = { status: string; file?: string; loaded?: number; total?: number }

/** Turns transformers.js download events into `{progress}` messages. The shown value never falls
 *  (a second, bigger file joining the total would drop the share), but a message goes out whenever
 *  bytes move, at most every `everyMs`, so the parent's stall timer sees a slow connection is alive. */
export function downloadTracker(
    send: (p: number) => void,
    now: () => number = Date.now,
    everyMs = 500,
): (e: DownloadEvent) => void {
    const files = new Map<string, { loaded: number; total: number }>()
    let high = 0
    let lastSent = -Infinity
    let lastBytes = -1
    return e => {
        // Only the model weights are big enough to report; the json files are noise.
        if (e.status !== 'progress' || !e.file?.endsWith('.onnx') || !e.total) return
        files.set(e.file, { loaded: e.loaded ?? 0, total: e.total })
        let l = 0
        let t = 0
        for (const f of files.values()) {
            l += f.loaded
            t += f.total
        }
        high = Math.max(high, Math.min(1, l / t))
        if (l === lastBytes) return
        lastBytes = l
        if (high === 1 || now() - lastSent >= everyMs) {
            lastSent = now()
            send(high)
        }
    }
}

export async function loadSpeechModel(cacheDir: string, onProgress: (p: number) => void): Promise<SpeechRunner> {
    const tf: any = await import('@huggingface/transformers')
    if (cacheDir) tf.env.cacheDir = cacheDir
    const progress_callback = downloadTracker(onProgress)
    const pipe = await tf.pipeline('automatic-speech-recognition', SPEECH_MODEL, {
        dtype: 'q8',
        // Four intra-op threads: this is a foreground task the user is waiting on, unlike the embedder.
        session_options: { intraOpNumThreads: 4, interOpNumThreads: 1, enableCpuMemArena: false },
        progress_callback,
    })
    const tok = pipe.tokenizer
    const model = pipe.model
    const proc = pipe.processor
    const gen = model.generation_config
    const sot: number = gen.decoder_start_token_id
    const langToId: Record<string, number> = gen.lang_to_id
    const ids: number[] = tok.convert_tokens_to_ids?.(['<|nocaptions|>']) ?? []
    const noCaptions: number | undefined = ids[0] ?? gen.no_captions_token_id

    const maxLength: number = model.config.max_target_positions ?? 448

    return {
        async run(samples, language) {
            const input = await proc(samples)
            // One decoder step from the start token: its logits say which language is spoken and how
            // likely it is that nothing is.
            const start = new tf.Tensor('int64', [BigInt(sot)], [1, 1])
            const { logits } = await model({ ...input, decoder_input_ids: start })
            const d = logits.data as Float32Array
            let max = -Infinity
            for (let i = 0; i < d.length; i++) if (d[i]! > max) max = d[i]!
            let z = 0
            for (let i = 0; i < d.length; i++) z += Math.exp(d[i]! - max)
            const noSpeechP = noCaptions === undefined ? 0 : Math.exp(d[noCaptions]! - max) / z
            let code = language
            if (!code) {
                let best = -Infinity
                for (const [tag, id] of Object.entries(langToId)) {
                    if (d[id]! > best) {
                        best = d[id]!
                        code = tag.replace(/[<|>]/g, '')
                    }
                }
            } else if (!(`<|${code}|>` in langToId)) {
                logits.dispose?.()
                throw new Error(`unknown language code ${code}`)
            }
            logits.dispose?.()
            if (noSpeechP > NO_SPEECH_THRESHOLD) return { text: '', language: code, noSpeech: true }
            // Whisper's own limit: `max_target_positions` (448) counts the prompt tokens too, so
            // `max_length` leaves exactly what is left for words. A smaller cap silently drops the end of
            // a dense 30 s window (fast speech, or a language that splits into many tokens).
            const out = await model.generate({ ...input, language: code, task: 'transcribe', max_length: maxLength })
            const text = tok.batch_decode(out, { skip_special_tokens: true })[0] as string
            return { text: text.replace(/\s+/g, ' ').trim(), language: code, noSpeech: false }
        },
        dispose: () => pipe.dispose(),
    }
}

const fromS16 = (b64: string): Float32Array => {
    const b = Buffer.from(b64, 'base64')
    const s = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 2)))
    return Float32Array.from(s, x => x / 32768)
}

/** Serve requests until stdin closes. Never returns normally: the process exits. */
export async function runSpeechWorker(load: SpeechLoader = loadSpeechModel): Promise<void> {
    const send = (m: object) => writeSync(1, JSON.stringify(m) + '\n')
    console.log = console.info = console.warn = (...a: unknown[]) => console.error(...a)
    watchParent(() => process.exit(0))

    let runner: SpeechRunner
    try {
        runner = await load(process.env.BISMUTH_SPEECH_CACHE ?? '', progress => send({ progress }))
    } catch (err) {
        send({ ready: false, error: String((err as Error)?.message ?? err) })
        process.exit(1)
    }
    send({ ready: true })

    let buf = ''
    const dec = new TextDecoder()
    let chain: Promise<void> = Promise.resolve()
    const reader = Bun.stdin.stream().getReader()
    for (;;) {
        const { done, value: chunk } = await reader.read()
        if (done) break
        buf += dec.decode(chunk, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl)
            buf = buf.slice(nl + 1)
            if (!line.trim()) continue
            const req = JSON.parse(line) as SpeechRequest
            chain = chain.then(async () => {
                try {
                    send({ id: req.id, ...(await runner.run(fromS16(req.pcm), req.language)) })
                } catch (err) {
                    send({ id: req.id, error: String((err as Error)?.message ?? err) })
                }
            })
        }
    }
    await chain
    process.exit(0)
}

if (import.meta.main) void runSpeechWorker()
