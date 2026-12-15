// Dictation: talk, and the words are typed into the note at the cursor. Sound from the microphone is
// cut into phrases at each pause, each phrase goes to the speech model on this machine, and its words
// go in at the spot, in order. Nothing is kept.
//
//   opening    The microphone is being opened; a refusal or a stop ends it.
//   listening  The microphone is on. Stop, an unplugged or silent device, a closed note, or a phrase
//              that could not be read leads to `finishing`.
//   finishing  The microphone is off and the words already said are still being written. When that
//              takes long, the dismiss key gives up on them. A start waits for it.
import { createSignal } from 'solid-js'
import type { EditorView } from '@codemirror/view'
import { MAX_PHRASE_SECONDS, VOICE_SAMPLE_RATE, type SpeechState } from '../../../core/src/voice/voiceTypes'
import { api } from '../api'
import { focusedNoteEditor } from '../editorRegistry'
import { canDictate, closeSpot, openSpot, showLevel, typeAtSpot } from '../editor/dictationSpot'
import { pushToast } from '../ui/toastStore'
import { openMicrophone, type Capture, type CaptureFactory } from './captureWorklet'
import { createResampler, loudness, toPcm16, type Resampler } from './pcm'
import { createPhraseCutter } from './phraseCutter'

export type DictationPhase = 'opening' | 'listening' | 'finishing'

const [phase, setPhase] = createSignal<DictationPhase | null>(null)
/** How loud the voice is, 0..1. */
const [level, setLevel] = createSignal(0)
/** How far the speech model's first download is, 0..1, or undefined when there is none. */
/** The last words are taking long enough to offer giving up on them. */
const [slow, setSlow] = createSignal(false)
const [downloading, setDownloading] = createSignal<number | undefined>()

/** What dictation is doing, or null when it is off. */
export const dictationPhase = phase
/** What the status bar says of it, or undefined when it is off. */
export const dictationLine = (stopKey: string) => {
    const now = phase()
    return now ? { phase: now, level: level(), downloading: downloading(), slow: slow(), stopKey } : undefined
}
/** True from the start until it is stopped: the next press stops it. */
export const dictating = (): boolean => phase() === 'opening' || phase() === 'listening'

export type DictationDeps = {
    microphone: CaptureFactory
    hear: (pcm: Int16Array, signal?: AbortSignal) => Promise<string>
    speech: () => Promise<SpeechState>
    /** Tells the person something; `words` are dictated words that found no note. */
    tell: (message: string, words?: string) => void
}

const REAL: DictationDeps = {
    microphone: openMicrophone,
    hear: (pcm, signal) => api.hearPhrase(pcm, signal),
    speech: () => api.speechState(),
    tell: (message, words) =>
        void pushToast(
            message,
            words === undefined
                ? { tone: 'danger', ttl: 8000 }
                : { ttl: 0, action: { label: 'copy', onClick: () => void navigator.clipboard?.writeText(words) } },
        ),
}
let deps = REAL
/** Replace the microphone, the speech model or the messages (tests, stories). Null puts them back. */
export function setDictationDeps(d: Partial<DictationDeps> | null): void {
    deps = d ? { ...REAL, ...d } : REAL
}

/** How long the device may send nothing at all before dictation stops, and how often that and a
 *  download are looked at; how long the last words may take before giving up is offered. Tests shorten
 *  them. */
export const dictationTiming = { silentMs: 10_000, lookMs: 500, retryMs: 500, slowMs: 5000 }

const PHRASE_MAX = MAX_PHRASE_SECONDS * VOICE_SAMPLE_RATE
const UNAVAILABLE = "dictation isn't available here"

type Session = {
    view: EditorView
    /** False once the note is closed; later words have nowhere to go. */
    open: boolean
    capture: Capture | null
    /** Phrases not yet read, oldest first. */
    queue: Int16Array[]
    reading: Promise<void> | null
    /** Reading failed, or was given up on: what is still queued is dropped. */
    failed: boolean
    /** Cuts the phrase being read short. */
    abort: AbortController
    /** The model has answered once, so nothing is being downloaded. */
    ready: boolean
    stoppedAt: number
    unplaced: string[]
    heardAt: number
    timer?: ReturnType<typeof setInterval>
    resampler?: Resampler
    cutter: ReturnType<typeof createPhraseCutter>
    ending: Promise<void> | null
}
let session: Session | null = null

function unsupported(): string | null {
    if (deps.microphone !== openMicrophone) return null
    const nav = globalThis.navigator
    const ipad = /iPad|iPhone/.test(nav?.userAgent ?? '') || (nav?.platform === 'MacIntel' && nav.maxTouchPoints > 1)
    return ipad || !nav?.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined' ? UNAVAILABLE : null
}

function microphoneSentence(e: unknown): string {
    const { name, message } = (e ?? {}) as { name?: string; message?: string }
    if (name === 'NotAllowedError' || name === 'SecurityError')
        return '__TAURI_INTERNALS__' in globalThis
            ? "bismuth can't use the microphone // allow it in System Settings, Privacy & Security, Microphone"
            : "bismuth can't use the microphone // allow it in your browser"
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no microphone found'
    if (name === 'NotReadableError') return "the microphone can't be opened // another app may be using it"
    return message || "couldn't start dictation"
}

const toInt16 = (samples: Float32Array): Int16Array => new Int16Array(toPcm16(samples).buffer)

/** The next phrases as one piece of sound: what piled up while the model was busy is read together,
 *  so it does not fall further behind. */
function nextSound(queue: Int16Array[]): Int16Array {
    let n = 0
    let size = 0
    while (n < queue.length && (n === 0 || size + queue[n].length <= PHRASE_MAX)) size += queue[n++].length
    const out = new Int16Array(size)
    let at = 0
    for (const p of queue.splice(0, n)) {
        out.set(p, at)
        at += p.length
    }
    return out
}

async function read(s: Session): Promise<void> {
    while (s.queue.length && !s.failed) {
        const sound = nextSound(s.queue)
        try {
            const words = (await hearTwice(sound, s.abort.signal)).trim()
            if (!words) continue
            if (s.open) typeAtSpot(s.view, words)
            else s.unplaced.push(words)
        } catch (e) {
            // not awaited: `end` waits for this very loop
            if (!s.abort.signal.aborted) fail(s, e)
        }
    }
}

/** A second try covers a server that was restarting. */
async function hearTwice(sound: Int16Array, signal?: AbortSignal): Promise<string> {
    try {
        return await deps.hear(sound, signal)
    } catch (e) {
        if (signal?.aborted) throw e
        await new Promise(r => setTimeout(r, dictationTiming.retryMs))
        return deps.hear(sound, signal)
    }
}

function enqueue(s: Session, phrases: Int16Array[]): void {
    s.queue.push(...phrases)
    if (s.queue.length && !s.reading) s.reading = read(s).finally(() => (s.reading = null))
}

function fail(s: Session, e: unknown): void {
    if (s.failed || session !== s) return
    s.failed = true
    deps.tell(`dictation stopped // ${(e instanceof Error && e.message) || "the last words couldn't be written down"}`)
    void end(s)
}

function end(s: Session): Promise<void> {
    return (s.ending ??= (async () => {
        s.stoppedAt = Date.now()
        setPhase('finishing')
        setLevel(0)
        if (s.open) showLevel(s.view, 0)
        // the capture hands over the sound it still holds before it closes
        await s.capture?.close().catch(() => {})
        if (s.resampler) enqueue(s, s.cutter.push(toInt16(s.resampler.flush())))
        const rest = s.cutter.flush()
        if (rest) enqueue(s, [rest])
        await s.reading
        clearInterval(s.timer)
        if (s.open) closeSpot(s.view)
        s.open = false
        const left = s.unplaced.join(' ')
        if (left) deps.tell(`the note was closed before these words // ${left}`, left)
        if (session === s) session = null
        setDownloading(undefined)
        setSlow(false)
        setPhase(null)
    })())
}

/** Stop listening; resolves when the words already said are in the note. */
export const stopDictation = (): Promise<void> => (session ? end(session) : Promise.resolve())

/** Give up on the last words when they are taking long. True when there was something to give up on. */
export function dropLastWords(): boolean {
    if (!session || !slow()) return false
    session.failed = true
    session.abort.abort()
    return true
}

/** The note a start is waiting to begin in, while the last session's words are being written. */
let next: EditorView | null = null

/** Start dictating into `view`, at its cursor or after its selection. */
export async function startDictation(view: EditorView): Promise<void> {
    if (session && !session.ending) return
    if (session) {
        // the words of the last one land first; another press meanwhile calls it off
        const waiting = next !== null
        next = waiting ? null : view
        if (waiting) return
        await session.ending
        if (next !== view) return
        next = null
        // closed while it waited
        if (!canDictate(view)) return
    }
    if (!canDictate(view)) return deps.tell("this note can't be typed in")
    const no = unsupported()
    if (no) return deps.tell(no)
    const s: Session = {
        view,
        open: true,
        capture: null,
        queue: [],
        reading: null,
        failed: false,
        abort: new AbortController(),
        ready: false,
        stoppedAt: 0,
        unplaced: [],
        heardAt: Date.now(),
        cutter: createPhraseCutter(),
        ending: null,
    }
    session = s
    setPhase('opening')
    view.focus()
    openSpot(view, () => {
        s.open = false
        void end(s)
    })
    try {
        const state = await deps.speech()
        if (s.ending) return
        if (!state.ok) throw new Error(state.reason ?? UNAVAILABLE)
        const capture = await deps.microphone(
            (samples, rate) => {
                s.heardAt = Date.now()
                s.resampler ??= createResampler(rate)
                enqueue(s, s.cutter.push(toInt16(s.resampler.push(samples))))
                if (s.ending) return
                const l = loudness(samples)
                setLevel(l)
                if (s.open) showLevel(s.view, l)
            },
            () => {
                if (s.ending) return
                deps.tell('the microphone stopped')
                void end(s)
            },
        )
        // stopped while the permission was being asked for
        if (s.ending) return void capture.close().catch(() => {})
        s.capture = capture
        s.heardAt = Date.now()
    } catch (e) {
        if (!s.ending) deps.tell(microphoneSentence(e))
        return void end(s)
    }
    setPhase('listening')
    // an empty phrase gets the model ready, and downloads it the first time
    hearTwice(new Int16Array(0)).then(
        () => {
            s.ready = true
            if (session === s) setDownloading(undefined)
        },
        e => fail(s, e),
    )
    s.timer = setInterval(() => look(s), dictationTiming.lookMs)
}

function look(s: Session): void {
    const now = Date.now()
    if (s.ending) {
        if (now - s.stoppedAt > dictationTiming.slowMs) setSlow(true)
    } else if (now - s.heardAt > dictationTiming.silentMs) {
        deps.tell('no sound is arriving from the microphone')
        void end(s)
    } else if (now - s.heardAt > dictationTiming.lookMs * 2) s.capture?.resume?.()
    if (s.ready) return
    deps.speech().then(
        st => {
            if (!s.ready && session === s) setDownloading(st.downloading)
        },
        () => {},
    )
}

/** Stop when it is on; otherwise start in `view`, or in the note last typed in. */
export function toggleDictation(view = focusedNoteEditor()?.view): Promise<void> {
    if (dictating()) return stopDictation()
    if (!view) {
        deps.tell('open a note to dictate into')
        return Promise.resolve()
    }
    if (document.activeElement?.closest('[data-cell]')) {
        deps.tell('dictation types into the note, not into a table cell')
        return Promise.resolve()
    }
    return startDictation(view)
}
