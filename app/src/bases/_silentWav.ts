// Story helper: audio a card's play button can load without a vault file behind it.
/** A silent 8-bit mono WAV of `ms` milliseconds, as a data URL a card's audio element can load. */
export const silentWav = (ms: number): string => wav(ms, () => 128)

/** One soft note, for a story a person listens to. */
export const toneWav = (ms: number, hz: number): string =>
    wav(ms, (i, n, rate) => 128 + Math.round(40 * Math.sin((2 * Math.PI * hz * i) / rate) * Math.sin((Math.PI * i) / n)))

function wav(ms: number, sample: (i: number, n: number, rate: number) => number): string {
    const rate = 8000
    const n = Math.round((rate * ms) / 1000)
    const bytes = new Uint8Array(44 + n)
    const view = new DataView(bytes.buffer)
    const tag = (at: number, text: string) =>
        [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)))
    tag(0, 'RIFF')
    view.setUint32(4, 36 + n, true)
    tag(8, 'WAVEfmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, rate, true)
    view.setUint32(28, rate, true)
    view.setUint16(32, 1, true)
    view.setUint16(34, 8, true)
    tag(36, 'data')
    view.setUint32(40, n, true)
    for (let i = 0; i < n; i++) bytes[44 + i] = sample(i, n, rate)
    let bin = ''
    bytes.forEach(b => (bin += String.fromCharCode(b)))
    return `data:audio/wav;base64,${btoa(bin)}`
}

const stopped = new WeakSet<HTMLMediaElement>()
/** Whether `fakeAudioPlayback` saw this element paused before its sound ended. */
export const wasStopped = (el: HTMLMediaElement): boolean => stopped.has(el)

/**
 * Stands in for the browser's media playback, which a headless run may refuse without a real user
 * gesture: `play()` records the element and "ends" it after `ms`; a `data:audio/mpeg` source is the
 * file that will not play (rejects, like an undecodable file). Returns the restore.
 */
export function fakeAudioPlayback(
    played: HTMLMediaElement[],
    ms = 300,
): () => void {
    const proto = HTMLMediaElement.prototype
    const realPlay = proto.play
    const realPause = proto.pause
    const timers = new WeakMap<HTMLMediaElement, ReturnType<typeof setTimeout>>()
    proto.play = function (this: HTMLMediaElement) {
        played.push(this)
        if (this.src.startsWith('data:audio/mpeg'))
            return Promise.reject(new Error('the file will not play'))
        timers.set(
            this,
            setTimeout(() => this.dispatchEvent(new Event('ended')), ms),
        )
        return Promise.resolve()
    }
    proto.pause = function (this: HTMLMediaElement) {
        if (timers.has(this)) {
            clearTimeout(timers.get(this))
            timers.delete(this)
            stopped.add(this)
        }
    }
    return () => {
        proto.play = realPlay
        proto.pause = realPause
    }
}
