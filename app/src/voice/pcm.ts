// Turns what the microphone gives (floats at the device's own rate) into what the speech model
// takes (signed 16-bit little-endian at 16 kHz). No framework imports; dictation owns the state.
import { VOICE_SAMPLE_RATE } from '../../../core/src/voice/voiceTypes'

/** Taps on each side of a sample, in units of the low-pass filter's zero crossings. */
const ZEROS = 12

export type Resampler = {
    /** Feed the next chunk; returns every output sample that is now final. */
    push(input: Float32Array): Float32Array
    /** The tail still held back at the end of the sound; the resampler is then spent. */
    flush(): Float32Array
}

/**
 * A windowed-sinc resampler whose state carries across `push` calls, so the output is the same
 * however the input is cut into chunks: no click at a join, no drift in pitch or length. Below the
 * output rate's Nyquist the sinc is a low-pass at that rate, so downsampling does not alias.
 */
export function createResampler(inRate: number, outRate: number = VOICE_SAMPLE_RATE): Resampler {
    const step = inRate / outRate
    const scale = Math.max(1, step)
    const hw = Math.ceil(ZEROS * scale)
    let buf = new Float32Array(0)
    let base = 0
    let next = 0
    let total = 0

    function run(finalizing: boolean): Float32Array {
        const last = finalizing ? total - 1 : base + buf.length - 1 - hw
        const count = Math.max(0, Math.floor((last - next) / step) + 1)
        const out = new Float32Array(count)
        for (let k = 0; k < count; k++) {
            const c = next
            const lo = Math.ceil(c - hw)
            const hi = Math.floor(c + hw)
            let acc = 0
            let wsum = 0
            for (let j = lo; j <= hi; j++) {
                const x = j - c
                const a = Math.PI * (x / scale)
                const w = (x === 0 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos((Math.PI * x) / hw))
                wsum += w
                if (j >= 0 && j < total) acc += w * buf[j - base]
            }
            out[k] = acc / wsum
            next += step
        }
        const drop = Math.max(0, Math.floor(next) - hw - base)
        if (drop > 0) {
            buf = buf.slice(Math.min(drop, buf.length))
            base += drop
        }
        return out
    }

    return {
        push(input) {
            const joined = new Float32Array(buf.length + input.length)
            joined.set(buf)
            joined.set(input, buf.length)
            buf = joined
            total += input.length
            return run(false)
        },
        flush: () => run(true),
    }
}

/** Floats in -1..1 to signed 16-bit little-endian bytes. */
export function toPcm16(samples: Float32Array): Uint8Array {
    const out = new Uint8Array(samples.length * 2)
    const view = new DataView(out.buffer)
    for (let i = 0; i < samples.length; i++) {
        const v = Math.max(-1, Math.min(1, samples[i]))
        view.setInt16(i * 2, Math.round(v < 0 ? v * 32768 : v * 32767), true)
    }
    return out
}

/** How loud a chunk is, 0..1: its rms on a dB scale from -60 dB (silence) to 0 dB (full scale). */
export function loudness(samples: Float32Array): number {
    if (samples.length === 0) return 0
    let sum = 0
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
    const rms = Math.sqrt(sum / samples.length)
    if (rms <= 0) return 0
    return Math.max(0, Math.min(1, (20 * Math.log10(rms) + 60) / 60))
}
