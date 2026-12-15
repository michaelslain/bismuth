import { describe, expect, test } from 'bun:test'
import { createPhraseCutter } from './phraseCutter'

const RATE = 16_000
let seed = 7
const noise = (seconds: number, amp: number) =>
    Int16Array.from({ length: Math.round(seconds * RATE) }, () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return Math.round((seed / 0x3fffffff - 1) * amp)
    })
const quiet = (s: number) => noise(s, 40)
const join = (...parts: Int16Array[]) => Int16Array.from(parts.flatMap(p => Array.from(p)))
/** Syllables: loud, with a short dip between, as speech has. A steady sound is background. */
const talk = (s: number) =>
    join(...Array.from({ length: Math.round(s * 4) }, () => join(noise(0.19, 8000), quiet(0.06))))

function cut(pcm: Int16Array, chunk: number) {
    const c = createPhraseCutter()
    const out: Int16Array[] = []
    for (let i = 0; i < pcm.length; i += chunk) out.push(...c.push(pcm.slice(i, i + chunk)))
    const rest = c.flush()
    return rest ? [...out, rest] : out
}

describe('phrase cutter', () => {
    test('a pause ends a phrase; a breath inside one does not', () => {
        const pcm = join(quiet(1), talk(2), quiet(0.3), talk(1), quiet(1.5), talk(2), quiet(0.2))
        expect(cut(pcm, 1000)).toHaveLength(2)
    })

    test('the cuts do not depend on how the sound is chunked', () => {
        const pcm = join(quiet(1), talk(2), quiet(1.2), talk(1), quiet(1.2), talk(1))
        const whole = cut(pcm, pcm.length)
        expect(whole).toHaveLength(3)
        for (const chunk of [123, 4096]) expect(cut(pcm, chunk)).toEqual(whole)
    })

    test('a device that sends zeros first does not hide the pauses after', () => {
        const pcm = join(new Int16Array(RATE / 10), quiet(1), talk(1.5), quiet(2), talk(1.5), quiet(2))
        expect(cut(pcm, 1000)).toHaveLength(2)
    })

    test('silence gives nothing, and takes no memory', () => {
        const c = createPhraseCutter()
        for (let i = 0; i < 60; i++) expect(c.push(quiet(1))).toEqual([])
        expect(c.flush()).toBeNull()
    })

    test('talk without a pause is cut before 30 s and loses no sound', () => {
        const pcm = join(quiet(0.2), talk(70))
        const out = cut(pcm, 1600)
        expect(out.length).toBeGreaterThan(2)
        for (const p of out) expect(p.length).toBeLessThanOrEqual(30 * RATE)
        expect(join(...out)).toEqual(pcm)
    })

    test('a steady hum becomes background', () => {
        const c = createPhraseCutter()
        c.push(join(quiet(1), noise(30, 3000)))
        c.flush()
        expect(c.push(noise(10, 3000))).toEqual([])
        expect(c.flush()).toBeNull()
    })

    test('what was being said when it stops is kept', () => {
        expect(cut(join(quiet(1), talk(0.5)), 800)).toHaveLength(1)
    })

    test('starts over after a stop', () => {
        const c = createPhraseCutter()
        c.push(join(quiet(1), talk(1)))
        expect(c.flush()).not.toBeNull()
        expect(c.flush()).toBeNull()
    })
})
