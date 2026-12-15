// Fits the phrase cutter of dictation (app/src/voice/phraseCutter.ts): how long a pause ends a
// phrase and how far speech stands above the background. Spoken by macOS `say` to files (nothing is
// played), mixed with noise, cut, and read by the real speech model; scored by word error rate
// against the text, and by how long a phrase waits for its words. Voices are split: the setting is
// picked on one half and reported on the other.
//
// Measured: 0.8 s and 9 dB. Word errors on the voices it was picked on: 2.5%, the same as uncut. On
// the other voices: 4.6% against 2.7% uncut, most of it one robotic voice (Fred) under loud noise and
// a name with two spellings.
//
// Usage: bun bench/dictationPauses.ts --home <BISMUTH_HOME holding the model> [--out <dir>]
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createPhraseCutter } from '../app/src/voice/phraseCutter'
import { createSpeechEngine } from '../core/src/voice/speech'

const arg = (n: string) => {
    const i = process.argv.indexOf(`--${n}`)
    return i < 0 ? undefined : process.argv[i + 1]
}
const HOME = arg('home')
if (!HOME) throw new Error('usage: bun bench/dictationPauses.ts --home <BISMUTH_HOME> [--out <dir>]')
const OUT = arg('out') ?? join(import.meta.dir, '..', '.claude', 'run', 'pauses')
mkdirSync(OUT, { recursive: true })

// [[slnc N]] is a silence of N ms: the pauses a person makes inside a thought, and between two.
const TEXTS = [
    'We still need a place to stay near the river. [[slnc 700]] Ask Ana which neighborhood she liked, [[slnc 350]] because she was there last spring. [[slnc 1200]] Then book the train before the weekend.',
    'The second chapter argues that memory is rebuilt [[slnc 450]] every time we use it. [[slnc 900]] That would explain [[slnc 600]] why two people remember the same dinner differently. [[slnc 800]] I should check the source.',
]
const VOICES = { fit: ['Samantha', 'Daniel', 'Moira'], held: ['Karen', 'Rishi', 'Fred'] }
const NOISE_DB = [null, 30, 15]
const GRID = [0.4, 0.6, 0.8, 1.1].flatMap(pauseSeconds => [6, 9, 12, 15].map(marginDb => ({ pauseSeconds, marginDb })))

const words = (s: string) => s.toLowerCase().replace(/\[\[.*?\]\]/g, ' ').replace(/[^\p{L}\p{N}' ]/gu, ' ').split(/\s+/).filter(Boolean)
function wordErrors(ref: string[], got: string[]): number {
    let row = got.map((_, j) => j + 1)
    row.unshift(0)
    ref.forEach((w, i) => {
        const next = [i + 1]
        got.forEach((g, j) => next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + (w === g ? 0 : 1))))
        row = next
    })
    return row.at(-1)!
}

function spoken(voice: string, t: number): Int16Array {
    const wav = join(OUT, `${voice}-${t}.wav`)
    if (!existsSync(wav)) {
        const r = spawnSync('say', ['-v', voice, '-o', wav, '--data-format=LEI16@16000', TEXTS[t]!], { encoding: 'utf8' })
        if (r.status !== 0) throw new Error(r.stderr)
    }
    const b = readFileSync(wav)
    const at = b.indexOf('data') + 8
    return new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.length - ((b.length - at) % 2)))
}

/** White noise `snr` dB under the speech, with two seconds of it in front and behind. */
function withRoom(pcm: Int16Array, snr: number | null): Int16Array {
    const pad = 32_000
    const out = new Int16Array(pcm.length + 2 * pad)
    out.set(pcm, pad)
    const rms = Math.sqrt(pcm.reduce((a, x) => a + x * x, 0) / pcm.length)
    const amp = snr === null ? 4 : rms * 10 ** (-snr / 20) * Math.sqrt(3)
    let seed = 12345
    for (let i = 0; i < out.length; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        out[i] = Math.max(-32768, Math.min(32767, out[i]! + (seed / 0x3fffffff - 1) * amp))
    }
    return out
}

const engine = createSpeechEngine({ cacheDir: join(HOME, 'models') })
// Kept on disk, so a run that is cut short picks up where it stopped.
const HEARD = join(OUT, 'heard.jsonl')
const heard = new Map<string, string>(
    existsSync(HEARD) ? readFileSync(HEARD, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [],
)
async function read(p: Int16Array): Promise<string> {
    const key = Bun.hash(new Uint8Array(p.buffer, p.byteOffset, p.byteLength)).toString()
    if (!heard.has(key)) {
        const r = await engine.run(p, { language: 'en' })
        const text = r.noSpeech ? '' : r.text
        heard.set(key, text)
        appendFileSync(HEARD, JSON.stringify([key, text]) + '\n')
    }
    return heard.get(key)!
}

async function score(voices: string[], tuning: { pauseSeconds: number; marginDb: number } | null) {
    let errors = 0
    let total = 0
    let phrases = 0
    for (const v of voices)
        for (let t = 0; t < TEXTS.length; t++)
            for (const snr of NOISE_DB) {
                const pcm = withRoom(spoken(v, t), snr)
                const parts: Int16Array[] = []
                if (tuning) {
                    const c = createPhraseCutter(tuning)
                    for (let i = 0; i < pcm.length; i += 700) parts.push(...c.push(pcm.slice(i, i + 700)))
                    const rest = c.flush()
                    if (rest) parts.push(rest)
                } else parts.push(pcm)
                const got: string[] = []
                for (const p of parts) got.push(...words(await read(p)))
                const ref = words(TEXTS[t]!)
                errors += wordErrors(ref, got)
                total += ref.length
                phrases += parts.length
            }
    return { wer: (100 * errors) / total, phrases }
}

const line = (name: string, r: { wer: number; phrases: number }) =>
    console.log(`${name.padEnd(28)} word errors ${r.wer.toFixed(1)}%  phrases ${r.phrases}`)
try {
    line('fit // uncut', await score(VOICES.fit, null))
    const rows: { t: (typeof GRID)[number]; wer: number; phrases: number }[] = []
    for (const t of GRID) {
        const r = await score(VOICES.fit, t)
        rows.push({ t, ...r })
        line(`fit // pause ${t.pauseSeconds} margin ${t.marginDb}`, r)
    }
    // The fewest errors; between equals the shortest pause, which shows words soonest.
    const best = rows.sort((a, b) => a.wer - b.wer || a.t.pauseSeconds - b.t.pauseSeconds)[0]!
    console.log('picked', JSON.stringify(best.t))
    line('held // uncut', await score(VOICES.held, null))
    line('held // picked', await score(VOICES.held, best.t))
    const p = withRoom(spoken('Karen', 0), 30).slice(0, 4 * 16_000)
    const t0 = performance.now()
    await engine.run(p, { language: 'en' })
    console.log(`a 4 s phrase takes ${((performance.now() - t0) / 1000).toFixed(2)} s`)
} finally {
    engine.dispose()
}
process.exit(0)
