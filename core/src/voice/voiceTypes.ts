// What the app and the server say to each other about dictation. No imports: the app bundles this
// file too.

/** Sound is mono, signed 16-bit little-endian, at this rate. */
export const VOICE_SAMPLE_RATE = 16000

/** A phrase is at most this long: what the speech model reads in one go. */
export const MAX_PHRASE_SECONDS = 30
export const MAX_PHRASE_BYTES = MAX_PHRASE_SECONDS * VOICE_SAMPLE_RATE * 2

/** Whether speech can be turned into words here; `downloading` is 0..1 while the model is fetched. */
export type SpeechState = { ok: boolean; reason?: string; downloading?: number }
