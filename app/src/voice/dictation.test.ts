import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { VOICE_SAMPLE_RATE } from '../../../core/src/voice/voiceTypes'
import { dictationSpot, spotClosed } from '../editor/dictationSpot'
import type { SamplesListener } from './captureWorklet'
import {
    dictating,
    dictationLine,
    dictationPhase,
    dictationTiming,
    dropLastWords,
    setDictationDeps,
    startDictation,
    stopDictation,
    toggleDictation,
    type DictationDeps,
} from './dictation'

/** The parts of a view dictation touches; bun has no DOM to mount a real one. */
function fakeView(doc: string, anchor = doc.length, head = anchor) {
    const v = {
        state: EditorState.create({ doc, selection: { anchor, head }, extensions: [dictationSpot] }),
        dispatch(spec: TransactionSpec) {
            v.state = v.state.update(spec).state
        },
        focus() {},
        dom: { style: { setProperty() {}, removeProperty() {} } },
    }
    return v as typeof v & EditorView
}

/** Speech-like noise (it dips between syllables), or near silence. */
function sound(seconds: number, loud: boolean): Float32Array {
    const out = new Float32Array(seconds * VOICE_SAMPLE_RATE)
    for (let i = 0; i < out.length; i++) {
        const dip = Math.sin((i / VOICE_SAMPLE_RATE) * 2 * Math.PI * 4) > -0.5 ? 1 : 0.02
        out[i] = Math.sin(i * 0.3) * (loud ? 0.3 * dip : 0.0005)
    }
    return out
}

let mic: { send: SamplesListener; unplug: () => void; closed: number }
let told: [string, string?][]
let heard: number[]
const until = async (f: () => boolean) => {
    for (let i = 0; i < 400 && !f(); i++) await Bun.sleep(5)
    expect(f()).toBe(true)
}
const timing = { ...dictationTiming }

function use(d: Partial<DictationDeps> = {}) {
    let n = 0
    setDictationDeps({
        microphone: async (send, unplug) => {
            mic = { send, unplug, closed: 0 }
            return { close: async () => void mic.closed++ }
        },
        hear: async pcm => {
            if (!pcm.length) return ''
            heard.push(pcm.length / VOICE_SAMPLE_RATE)
            return `Phrase ${++n}.`
        },
        speech: async () => ({ ok: true }),
        tell: (...a) => void told.push(a),
        ...d,
    })
}
const say = (seconds = 1) => {
    mic.send(sound(0.5, false), VOICE_SAMPLE_RATE)
    mic.send(sound(seconds, true), VOICE_SAMPLE_RATE)
    mic.send(sound(1, false), VOICE_SAMPLE_RATE)
}

beforeEach(() => {
    told = []
    heard = []
    dictationTiming.retryMs = 1
    use()
})
afterEach(async () => {
    await stopDictation()
    Object.assign(dictationTiming, timing)
    setDictationDeps(null)
})

describe('dictation', () => {
    test('each phrase is typed at the cursor after its pause, and the caret follows', async () => {
        const v = fakeView('Plan. End')
        v.dispatch({ selection: { anchor: 5 } })
        await startDictation(v)
        expect(dictationPhase()).toBe('listening')
        say()
        await until(() => v.state.doc.toString() === 'Plan. Phrase 1. End')
        say()
        await until(() => v.state.doc.toString() === 'Plan. Phrase 1. Phrase 2. End')
        expect(v.state.selection.main.head).toBe('Plan. Phrase 1. Phrase 2.'.length)
        expect(told).toEqual([])
    })

    test('a stop writes the phrase still being said, then turns everything off', async () => {
        const v = fakeView('')
        await startDictation(v)
        mic.send(sound(0.5, false), VOICE_SAMPLE_RATE)
        mic.send(sound(1, true), VOICE_SAMPLE_RATE)
        const stopped = stopDictation()
        expect(dictating()).toBe(false)
        expect(dictationPhase()).toBe('finishing')
        await stopped
        expect(v.state.doc.toString()).toBe('Phrase 1.')
        expect(mic.closed).toBe(1)
        expect(dictationPhase()).toBeNull()
    })

    test('a selection is kept and the words go after it', async () => {
        const v = fakeView('keep this', 0, 4)
        await startDictation(v)
        say()
        await until(() => v.state.doc.toString() === 'keep Phrase 1. this')
        expect(v.state.selection.main).toMatchObject({ from: 0, to: 4 })
    })

    test('typing elsewhere meanwhile moves the spot, not the words', async () => {
        const v = fakeView('ab')
        await startDictation(v)
        v.dispatch({ changes: { from: 0, insert: 'XX ' }, selection: { anchor: 3 } })
        say()
        await until(() => v.state.doc.toString() === 'XX ab Phrase 1.')
        expect(v.state.selection.main.head).toBe(3)
    })

    test('phrases that pile up while the model is busy are read together, in order', async () => {
        let free = () => {}
        const busy = new Promise<void>(r => (free = r))
        let n = 0
        use({
            hear: async pcm => {
                if (!pcm.length) return ''
                heard.push(pcm.length)
                if (++n === 1) await busy
                return `Read ${n}.`
            },
        })
        const v = fakeView('')
        await startDictation(v)
        say()
        say()
        say()
        free()
        await stopDictation()
        expect(heard.length).toBe(2)
        expect(v.state.doc.toString()).toBe('Read 1. Read 2.')
    })

    test('a phrase is tried twice; a second failure stops and says why', async () => {
        let tries = 0
        use({
            hear: async pcm => {
                if (!pcm.length) return ''
                if (++tries === 1) throw new Error('once')
                if (tries === 2) return 'Again.'
                throw new Error('the model is gone')
            },
        })
        const v = fakeView('')
        await startDictation(v)
        say()
        await until(() => v.state.doc.toString() === 'Again.')
        say()
        await until(() => dictationPhase() === null)
        expect(told).toEqual([['dictation stopped // the model is gone']])
        expect(mic.closed).toBe(1)
    })

    test('a refused microphone says what to do and leaves nothing on', async () => {
        use({ microphone: () => Promise.reject(Object.assign(new Error('x'), { name: 'NotAllowedError' })) })
        await startDictation(fakeView(''))
        await until(() => dictationPhase() === null)
        expect(told).toEqual([["bismuth can't use the microphone // allow it in your browser"]])
    })

    test('speech that cannot run here never opens the microphone', async () => {
        let opened = false
        use({
            speech: async () => ({ ok: false, reason: 'not on this computer' }),
            microphone: async () => ((opened = true), { close: async () => {} }),
        })
        await startDictation(fakeView(''))
        await until(() => dictationPhase() === null)
        expect(opened).toBe(false)
        expect(told).toEqual([['not on this computer']])
    })

    test('a stop while the permission is asked for closes the microphone when it opens', async () => {
        let open = () => {}
        let closed = 0
        use({
            microphone: () => new Promise(r => (open = () => r({ close: async () => void closed++ }))),
        })
        const started = startDictation(fakeView(''))
        await Bun.sleep(5)
        await stopDictation()
        open()
        await started
        await until(() => closed === 1)
        expect(dictationPhase()).toBeNull()
    })

    test('a device that goes quiet or is unplugged ends it', async () => {
        dictationTiming.silentMs = 20
        dictationTiming.lookMs = 5
        await startDictation(fakeView(''))
        await until(() => dictationPhase() === null)
        Object.assign(dictationTiming, timing)
        await startDictation(fakeView(''))
        mic.unplug()
        await until(() => dictationPhase() === null)
        expect(told).toEqual([['no sound is arriving from the microphone'], ['the microphone stopped']])
    })

    test('a read-only note is refused, and so is no note at all', async () => {
        const v = fakeView('')
        const locked = {
            ...v,
            state: EditorState.create({ extensions: [dictationSpot, EditorState.readOnly.of(true)] }),
        } as unknown as EditorView
        await startDictation(locked)
        await toggleDictation(undefined)
        expect(told.map(t => t[0])).toEqual(["this note can't be typed in", 'open a note to dictate into'])
    })

    test('words that find their note closed are handed over instead of lost', async () => {
        const v = fakeView('')
        await startDictation(v)
        say()
        spotClosed(v)
        await until(() => dictationPhase() === null)
        expect(v.state.doc.toString()).toBe('')
        expect(told).toEqual([['the note was closed before these words // Phrase 1.', 'Phrase 1.']])
        expect(mic.closed).toBe(1)
    })

    test('a start while the last words are written waits for them', async () => {
        const v = fakeView('')
        await startDictation(v)
        say()
        void stopDictation()
        await startDictation(v)
        expect(v.state.doc.toString()).toBe('Phrase 1.')
        expect(dictationPhase()).toBe('listening')
    })

    test('a start that waits is called off by a closed note or by another press', async () => {
        const v = fakeView('')
        let opened = 0
        use({
            microphone: async send => {
                opened++
                mic = { send, unplug: () => {}, closed: 0 }
                return { close: async () => void mic.closed++ }
            },
        })
        await startDictation(v)
        void stopDictation()
        const first = startDictation(v)
        await startDictation(v)
        await first
        expect(opened).toBe(1)

        await startDictation(v)
        void stopDictation()
        const second = startDictation(v)
        spotClosed(v)
        await second
        expect(opened).toBe(2)
        expect(dictationPhase()).toBeNull()
    })

    test('last words that take long can be given up on', async () => {
        dictationTiming.slowMs = 10
        dictationTiming.lookMs = 5
        let cut = false
        use({
            hear: (pcm, signal) =>
                pcm.length
                    ? new Promise((_, no) => signal!.addEventListener('abort', () => ((cut = true), no(new Error('cut')))))
                    : Promise.resolve(''),
        })
        const v = fakeView('')
        await startDictation(v)
        say()
        const stopped = stopDictation()
        expect(dropLastWords()).toBe(false)
        await until(() => dictationLine('Escape')?.slow === true)
        expect(dropLastWords()).toBe(true)
        await stopped
        expect(cut).toBe(true)
        expect(told).toEqual([])
        expect(dictationPhase()).toBeNull()
    })

    test('a model that cannot get ready is tried twice, and words being read then still land', async () => {
        let tries = 0
        let answer = (_: string) => {}
        use({
            hear: pcm => {
                if (pcm.length) return new Promise(r => (answer = r))
                return ++tries === 1 ? Promise.reject(new Error('dropped')) : new Promise((_, no) => setTimeout(() => no(new Error('no network')), 30))
            },
        })
        const v = fakeView('')
        await startDictation(v)
        say()
        await until(() => told.length === 1)
        answer('Saved.')
        await until(() => dictationPhase() === null)
        expect(tries).toBe(2)
        expect(told).toEqual([['dictation stopped // no network']])
        expect(v.state.doc.toString()).toBe('Saved.')
    })
})
