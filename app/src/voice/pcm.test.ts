import { describe, expect, it } from 'bun:test'
import { createResampler, loudness, toPcm16 } from './pcm'

function sine(freq: number, rate: number, seconds: number, amp = 0.5): Float32Array {
    const out = new Float32Array(Math.round(rate * seconds))
    for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate)
    return out
}

function oneShot(input: Float32Array, rate: number): Float32Array {
    const r = createResampler(rate)
    const a = r.push(input)
    const b = r.flush()
    const out = new Float32Array(a.length + b.length)
    out.set(a)
    out.set(b, a.length)
    return out
}

/** Frequency from the spacing of rising zero crossings, in the middle of the signal. */
function frequency(x: Float32Array, rate = 16000): number {
    const rises: number[] = []
    for (let i = 1; i < x.length; i++) {
        if (x[i - 1] < 0 && x[i] >= 0) rises.push(i - x[i] / (x[i] - x[i - 1]))
    }
    const mid = rises.slice(5, rises.length - 5)
    return (rate * (mid.length - 1)) / (mid[mid.length - 1] - mid[0])
}

const rms = (x: Float32Array) => Math.sqrt(x.reduce((n, v) => n + v * v, 0) / x.length)

describe('createResampler', () => {
    for (const rate of [44100, 48000]) {
        it(`keeps a 440 Hz tone at 440 Hz from ${rate}`, () => {
            const out = oneShot(sine(440, rate, 2), rate)
            expect(Math.abs(out.length - 32000)).toBeLessThanOrEqual(1)
            expect(frequency(out)).toBeCloseTo(440, 1)
            expect(rms(out.subarray(2000, out.length - 2000))).toBeCloseTo(0.5 / Math.SQRT2, 2)
        })

        it(`gives the same samples however ${rate} input is cut into chunks`, () => {
            const input = sine(440, rate, 1)
            const whole = oneShot(input, rate)
            for (const size of [128, 1000, 2048, 4410]) {
                const r = createResampler(rate)
                const parts: Float32Array[] = []
                for (let at = 0; at < input.length; at += size) parts.push(r.push(input.subarray(at, at + size)))
                parts.push(r.flush())
                const joined = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
                let at = 0
                for (const p of parts) {
                    joined.set(p, at)
                    at += p.length
                }
                expect(joined.length).toBe(whole.length)
                let worst = 0
                for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs(joined[i] - whole[i]))
                expect(worst).toBeLessThan(1e-6)
            }
        })

        it(`has no jump at chunk joins from ${rate}`, () => {
            const r = createResampler(rate)
            const input = sine(440, rate, 1)
            const out: number[] = []
            for (let at = 0; at < input.length; at += 2048) out.push(...r.push(input.subarray(at, at + 2048)))
            // a 440 Hz sine at amplitude 0.5 moves at most 0.5 * 2 * pi * 440 / 16000 per sample
            const most = (0.5 * 2 * Math.PI * 440) / 16000
            let biggest = 0
            for (let i = 1; i < out.length; i++) biggest = Math.max(biggest, Math.abs(out[i] - out[i - 1]))
            expect(biggest).toBeLessThan(most * 1.05)
        })
    }

    it('removes what 16 kHz cannot hold instead of folding it back', () => {
        const out = oneShot(sine(15000, 48000, 1, 0.5), 48000)
        expect(rms(out.subarray(2000, out.length - 2000))).toBeLessThan(0.02)
    })

    it('passes a 16 kHz input through unchanged in length', () => {
        const out = oneShot(sine(440, 16000, 1), 16000)
        expect(out.length).toBe(16000)
    })
})

describe('toPcm16', () => {
    it('writes little-endian and clamps', () => {
        const b = toPcm16(Float32Array.of(0, 1, -1, 2, -2, 0.5))
        const v = new DataView(b.buffer)
        expect([0, 1, 2, 3, 4, 5].map(i => v.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 32767, -32768, 16384])
    })
})

describe('loudness', () => {
    it('is 0 for silence, near 1 at full scale, and rises with the sound', () => {
        expect(loudness(new Float32Array(100))).toBe(0)
        expect(loudness(new Float32Array(100).fill(1))).toBe(1)
        expect(loudness(sine(440, 16000, 0.1, 0.01))).toBeLessThan(loudness(sine(440, 16000, 0.1, 0.5)))
    })
})
