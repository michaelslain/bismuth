// Cuts the sound of someone talking into phrases, one per pause, so each can be turned into words
// while they go on. Pure: samples in (signed 16-bit, 16 kHz), phrases out, the same however the
// input is chunked. Every sample that holds speech is in exactly one phrase.
import { MAX_PHRASE_SECONDS, VOICE_SAMPLE_RATE } from '../../../core/src/voice/voiceTypes'

export type PhraseTuning = {
    /** A quiet stretch this long ends a phrase. */
    pauseSeconds: number
    /** Speech is this many dB above the background. */
    marginDb: number
}

/** Fitted with `bench/dictationPauses.ts`; its header holds the measurement. */
export const PHRASE_TUNING: PhraseTuning = { pauseSeconds: 0.8, marginDb: 9 }

const FRAME = VOICE_SAMPLE_RATE / 50
/** The background is the quietest frame of this many seconds. */
const FLOOR_SECONDS = 10
/** Sound kept in front of the first loud frame, so a soft first consonant is not cut off. */
const LEAD_SECONDS = 0.3

/** A phrase with no pause is cut at its quietest moment in this many seconds before the limit. */
const CUT_SEARCH_SECONDS = 5

/** The sample index inside [from, to] where the sound is quietest: the middle of the quietest 100 ms
 *  frame. `pcm` holds samples from `from` on (offset 0 is `from`). */
function quietestCut(pcm: ArrayLike<number>, from: number): number {
    const frame = VOICE_SAMPLE_RATE / 10
    const hop = FRAME
    const n = pcm.length
    if (n <= frame) return from + (n >> 1)
    // Prefix sums of squares make each frame O(1).
    const sq = new Float64Array(n + 1)
    for (let i = 0; i < n; i++) sq[i + 1] = sq[i]! + pcm[i]! * pcm[i]!
    let best = Infinity
    let at = 0
    for (let s = 0; s + frame <= n; s += hop) {
        const e = sq[s + frame]! - sq[s]!
        // `<=` keeps the LAST of equal frames: a flat stretch is cut near its end, close to the limit,
        // which keeps windows long.
        if (e <= best) {
            best = e
            at = s
        }
    }
    return from + at + (frame >> 1)
}

const frameDb = (pcm: Int16Array, from: number): number => {
    let sum = 0
    for (let i = from; i < from + FRAME; i++) sum += pcm[i]! * pcm[i]!
    return 10 * Math.log10(sum / FRAME + 1)
}

export type PhraseCutter = {
    /** Feed the next samples; returns the phrases that ended in them. */
    push(samples: Int16Array): Int16Array[]
    /** The phrase still open when the person stops, or null when nothing was said since the last. */
    flush(): Int16Array | null
}

export function createPhraseCutter(tuning: PhraseTuning = PHRASE_TUNING): PhraseCutter {
    const pauseFrames = Math.round((tuning.pauseSeconds * VOICE_SAMPLE_RATE) / FRAME)
    const floorFrames = (FLOOR_SECONDS * VOICE_SAMPLE_RATE) / FRAME
    const lead = LEAD_SECONDS * VOICE_SAMPLE_RATE
    const limit = MAX_PHRASE_SECONDS * VOICE_SAMPLE_RATE
    /** Samples not yet handed out, and how many of them are measured. */
    let held = new Int16Array(0)
    let seen = 0
    const recent: number[] = []
    let quiet = 0
    let spoken = false

    const drop = (n: number) => {
        held = held.slice(n)
        seen = Math.max(0, seen - n)
    }

    return {
        push(samples) {
            const joined = new Int16Array(held.length + samples.length)
            joined.set(held)
            joined.set(samples, held.length)
            held = joined
            const out: Int16Array[] = []
            while (seen + FRAME <= held.length) {
                const db = frameDb(held, seen)
                seen += FRAME
                // Digital silence is a device that sends nothing, not the room: it never sets the
                // background that speech is measured against.
                if (db > 0) recent.push(db)
                if (recent.length > floorFrames) recent.shift()
                const loud = db > 0 && db > Math.min(...recent) + tuning.marginDb
                quiet = loud ? 0 : quiet + 1
                if (loud) spoken = true
                if (!spoken) {
                    if (seen > lead) drop(seen - lead)
                } else if (quiet >= pauseFrames) {
                    out.push(held.slice(0, seen))
                    drop(seen)
                    spoken = false
                } else if (seen >= limit) {
                    const from = seen - CUT_SEARCH_SECONDS * VOICE_SAMPLE_RATE
                    const cut = quietestCut(held.subarray(from, seen), from)
                    out.push(held.slice(0, cut))
                    drop(cut)
                }
            }
            return out
        },
        flush() {
            const rest = spoken ? held : null
            held = new Int16Array(0)
            seen = quiet = 0
            spoken = false
            return rest
        },
    }
}
