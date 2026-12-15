// Microphone capture: getUserMedia, an AudioContext at the device's own rate, and an AudioWorklet
// loaded from a blob URL (the CSP's script-src carries `blob:`). The worklet hands back the mono
// float samples in chunks of 2048; dictation resamples them.

/** Receives each chunk with the context's rate. */
export type SamplesListener = (samples: Float32Array, rate: number) => void

export type Capture = {
    /** Hands over the samples still held, releases the microphone and closes the context. Safe to call twice. */
    close(): Promise<void>
    /** Asks a device that went quiet (a suspended audio context) to go on. */
    resume?(): void
}

export type CaptureFactory = (onSamples: SamplesListener, onEnded: () => void) => Promise<Capture>

const WORKLET_SOURCE = `
class BismuthCapture extends AudioWorkletProcessor {
    constructor() {
        super()
        this.buf = new Float32Array(2048)
        this.n = 0
        this.port.onmessage = e => {
            if (e.data === 'flush') {
                this.emit()
                this.port.postMessage({ flushed: true })
            }
        }
    }
    emit() {
        if (!this.n) return
        const out = this.buf.slice(0, this.n)
        this.n = 0
        this.port.postMessage({ samples: out }, [out.buffer])
    }
    process(inputs) {
        const ch = inputs[0] && inputs[0][0]
        if (ch) {
            for (let i = 0; i < ch.length; i++) {
                this.buf[this.n++] = ch[i]
                if (this.n === this.buf.length) this.emit()
            }
        }
        return true
    }
}
registerProcessor('bismuth-capture', BismuthCapture)
`

/** The real microphone, at the device's own rate: Firefox refuses a context that differs from the device.
 *  Rejects with the browser's own error; dictation turns it into a sentence. */
export const openMicrophone: CaptureFactory = async (onSamples, onEnded) => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
    let ctx: AudioContext | null = null
    let url: string | null = null
    const release = () => {
        for (const t of stream.getTracks()) t.stop()
        // not awaited: an interrupted context can keep it pending, and the microphone is off already
        if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {})
        if (url) URL.revokeObjectURL(url)
    }
    try {
        ctx = new AudioContext()
        url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }))
        await ctx.audioWorklet.addModule(url)
        const rate = ctx.sampleRate
        const source = ctx.createMediaStreamSource(stream)
        const node = new AudioWorkletNode(ctx, 'bismuth-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
        })
        let flushed: (() => void) | null = null
        node.port.onmessage = e => {
            if (e.data?.samples) onSamples(e.data.samples as Float32Array, rate)
            else if (e.data?.flushed) flushed?.()
        }
        // A worklet only runs while its output reaches the destination; a gain of 0 keeps it silent.
        const mute = ctx.createGain()
        mute.gain.value = 0
        source.connect(node).connect(mute).connect(ctx.destination)
        for (const t of stream.getAudioTracks()) t.addEventListener('ended', onEnded)
        // not awaited: an autoplay rule can keep it pending for good. Dictation waits for the
        // first sound instead, and gives up with a sentence when none comes.
        const resume = () => void ctx?.resume().catch(() => {})
        resume()
        let closing: Promise<void> | null = null
        return {
            resume,
            close: () =>
                (closing ??= (async () => {
                    for (const t of stream.getAudioTracks()) t.removeEventListener('ended', onEnded)
                    await new Promise<void>(resolve => {
                        flushed = resolve
                        node.port.postMessage('flush')
                        setTimeout(resolve, 300)
                    })
                    source.disconnect()
                    release()
                })()),
        }
    } catch (e) {
        release()
        throw e
    }
}
