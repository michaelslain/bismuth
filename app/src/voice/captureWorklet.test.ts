import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { openMicrophone } from './captureWorklet'

const g = globalThis as unknown as Record<string, unknown>
const real = { AudioContext: g.AudioContext, AudioWorkletNode: g.AudioWorkletNode }
const navigatorWas = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
let resumes: number
let stopped: number

/** A context an autoplay rule or a phone call holds up: `resume` and `close` never settle. */
class StuckContext {
    sampleRate = 48_000
    state = 'suspended'
    destination = {}
    audioWorklet = { addModule: async () => {} }
    resume() {
        resumes++
        return new Promise<void>(() => {})
    }
    close() {
        return new Promise<void>(() => {})
    }
    createMediaStreamSource() {
        return { connect: (node: unknown) => node, disconnect() {} }
    }
    createGain() {
        return { gain: { value: 1 }, connect: (node: unknown) => node }
    }
}
class Node {
    port = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        postMessage: () => this.port.onmessage?.({ data: { flushed: true } }),
    }
    connect(node: unknown) {
        return node
    }
}

beforeEach(() => {
    resumes = 0
    stopped = 0
    const track = { stop: () => void stopped++, addEventListener() {}, removeEventListener() {} }
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
    g.AudioContext = StuckContext
    g.AudioWorkletNode = Node
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { mediaDevices: { getUserMedia: async () => stream } },
    })
})
afterEach(() => {
    Object.assign(g, real)
    if (navigatorWas) Object.defineProperty(globalThis, 'navigator', navigatorWas)
    else delete g.navigator
})

const soon = <T>(p: Promise<T>) =>
    Promise.race([p, new Promise<'stuck'>(r => setTimeout(() => r('stuck'), 200))])

describe('openMicrophone', () => {
    it('opens, resumes and closes while the audio context is stuck', async () => {
        const capture = await soon(openMicrophone(() => {}, () => {}))
        if (capture === 'stuck') throw new Error('opening waits for the context')
        expect(resumes).toBe(1)
        capture.resume!()
        expect(resumes).toBe(2)
        expect(await soon(capture.close())).toBeUndefined()
        expect(stopped).toBe(1)
    })
})
