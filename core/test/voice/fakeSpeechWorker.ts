import { existsSync } from 'node:fs'
import { runSpeechWorker } from '../../src/voice/speechWorker'

/** The real worker loop and protocol around a model that is not one. Behaviour by env:
 *  FAKE_FAIL (load fails), FAKE_DOWNLOAD (report progress while loading), FAKE_SLOW=<ms> (each run
 *  takes that long). An all-zero window is "no speech"; any other returns `win<N>` and echoes the
 *  language it was asked for. */
let n = 0
void runSpeechWorker(async (_cache, onProgress) => {
    if (process.env.FAKE_DOWNLOAD) {
        onProgress(0.5)
        for (let i = 0; i < Number(process.env.FAKE_HEARTBEATS ?? 0); i++) {
            await Bun.sleep(100)
            onProgress(0.5)
        }
        onProgress(1)
    }
    // FAKE_BAD_FILE: a damaged weights file that fails the load for as long as it exists.
    const bad = process.env.FAKE_BAD_FILE
    if (bad && existsSync(bad)) throw new Error(`Load model from ${bad} failed: protobuf parsing failed (.onnx)`)
    if (process.env.FAKE_FAIL) throw new Error('network down')
    return {
        async run(samples, language) {
            await Bun.sleep(Number(process.env.FAKE_SLOW ?? 0))
            if (samples.every(s => s === 0)) return { text: '', noSpeech: true }
            return { text: `win${n++}${language ? `(${language})` : ''}`, language: language ?? 'en', noSpeech: false }
        },
        dispose() {},
    }
})
