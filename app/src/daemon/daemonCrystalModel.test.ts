import { test, expect } from 'bun:test'
import {
    barLines,
    crystalGrid,
    crystalLines,
    deriveMood,
    moodLabel,
    worksMood,
    initialSettle,
    settleMood,
    MOOD_SETTLE_MS,
    type DaemonMood,
    type MoodInput,
} from './daemonCrystalModel'

const SIZES = [14, 16, 22]
const base: MoodInput = {
    enabled: true,
    running: true,
    cronsRunning: 0,
    recentFailure: false,
    inboxDue: 0,
    inboxWorking: false,
    chatBusy: false,
    composing: false,
}

test('mood priority', () => {
    expect(
        deriveMood({
            ...base,
            running: false,
            chatBusy: true,
            chatSpeaking: true,
        }),
    ).toBe('asleep')
    expect(deriveMood({ ...base, enabled: false })).toBe('asleep')
    expect(
        deriveMood({
            ...base,
            chatBusy: true,
            chatSpeaking: true,
            composing: true,
            recentFailure: true,
        }),
    ).toBe('talking')
    expect(
        deriveMood({
            ...base,
            chatBusy: true,
            chatSpeaking: false,
            composing: true,
            recentFailure: true,
        }),
    ).toBe('thinking')
    // chatSpeaking absent defaults to false, so a busy chat with no streamed text reads as thinking
    expect(deriveMood({ ...base, chatBusy: true })).toBe('thinking')
    expect(deriveMood({ ...base, composing: true, recentFailure: true })).toBe(
        'listening',
    )
    expect(deriveMood({ ...base, recentFailure: true, cronsRunning: 2 })).toBe(
        'hurt',
    )
    expect(deriveMood({ ...base, inboxWorking: true, inboxDue: 3 })).toBe(
        'busy',
    )
    expect(deriveMood({ ...base, inboxDue: 1 })).toBe('alert')
    expect(deriveMood(base)).toBe('idle')
})

const draw = (m: DaemonMood, px = 16) => crystalLines(m, px)

test('a large crystal is the small drawing scaled up, so its lines keep their share of it', () => {
    expect(SIZES.map(crystalGrid)).toEqual(SIZES)
    expect(crystalGrid(110)).toBe(22)
})

test('every terrace stays inside the crystal and inside the terrace around it', () => {
    for (const px of SIZES) {
        const boxes = draw('idle', px).map(l => l.d.match(/[\d.]+/g)!.map(Number))
        // M x y H right V bottom H x Z
        boxes.forEach(([x, y, right, bottom], i) => {
            expect(right - x).toBeGreaterThan(1)
            expect(right - x).toBe(bottom - y)
            const [ox, oy, oRight, oBottom] = i === 0 ? [0, 0, px, px] : boxes[i - 1]
            expect(x).toBeGreaterThan(ox)
            expect(y).toBeGreaterThan(oy)
            expect(right).toBeLessThan(oRight)
            expect(bottom).toBeLessThan(oBottom)
        })
    }
})

test('every state is whole squares, and only pages to review fill any', () => {
    for (const m of ['asleep', 'idle', 'busy', 'talking', 'alert', 'hurt'] as const) {
        for (const l of draw(m, 22)) expect(l.d).toMatch(/^M[^M]+Z$/)
        expect(draw(m).some(l => l.solid)).toBe(m === 'alert')
    }
    expect(draw('alert').map(l => l.solid)).toEqual([false, true, true])
})

test('in the menu bar the five states tell apart by shape', () => {
    const seen: DaemonMood[] = ['asleep', 'idle', 'busy', 'alert', 'hurt']
    expect(new Set(seen.map(m => JSON.stringify(barLines(m, 16)))).size).toBe(seen.length)
    const [rim, band, pit] = barLines('busy', 16)
    expect([rim.solid, band.solid, pit.solid]).toEqual([false, true, false])
    expect(band.d).toBe(draw('idle')[1].d + draw('idle')[2].d)
    expect(rim.alpha).toBeLessThan(band.alpha)
    expect(barLines('hurt', 16)[0].d).not.toContain('Z')
})

test('off keeps every other terrace, and someone typing changes nothing', () => {
    for (const px of SIZES) expect(draw('asleep', px)).toEqual(draw('idle', px).filter((_, i) => i % 2 === 0).map(l => ({ ...l, hue: null })))
    expect(draw('listening')).toEqual(draw('idle'))
})

test('while it works each square starts a step ahead of the one around it, gold in the middle', () => {
    for (const px of SIZES) {
        const lines = draw('busy', px)
        const atStart = lines.map(l => lines[l.ahead! % lines.length].hue)
        expect(atStart.at(-1)).toBe('gold')
        expect(atStart).not.toEqual(draw('idle', px).map(l => l.hue))
        expect(lines.map(l => l.ahead)).toEqual(lines.map((_, i) => i + 1))
    }
})

test('ready and working draw in the two colourings, every other state in one ink', () => {
    expect(draw('idle', 22).map(l => l.hue)).toEqual(['violet', 'blue', 'green', 'gold'])
    expect(draw('busy', 22).map(l => l.hue)).toEqual(['gold', 'green', 'blue', 'violet'])
    for (const m of ['asleep', 'alert', 'hurt'] as const) expect(draw(m).every(l => l.hue === null)).toBe(true)
})

test('only working moves, and working and replying wear the working colours', () => {
    const all: DaemonMood[] = ['asleep', 'idle', 'listening', 'busy', 'thinking', 'talking', 'alert', 'hurt']
    expect(all.filter(m => draw(m).some(l => l.ahead !== null))).toEqual(['busy', 'thinking'])
    expect(all.filter(worksMood)).toEqual(['busy', 'thinking', 'talking'])
})

test('states are named as a tool names them', () => {
    const all: DaemonMood[] = ['asleep', 'idle', 'listening', 'busy', 'thinking', 'talking', 'alert', 'hurt']
    expect(all.map(moodLabel)).toEqual([
        'off', 'ready', 'ready', 'working', 'working', 'replying', 'to review', 'failed',
    ])
})

// ── Mood settle ────────────────────────────────────────────────────────────────────────────

test('settle: the first mood is shown immediately', () => {
    const s = initialSettle('idle', 1000)
    expect(s).toEqual({ shown: 'idle', pending: null, since: 1000 })
})

test('settle: a flip-flop burst under 1.5s never changes what is shown', () => {
    let s = initialSettle('idle', 0)
    s = settleMood(s, 'busy', 100)
    expect(s.shown).toBe('idle')
    s = settleMood(s, 'idle', 200)
    expect(s.pending).toBeNull()
    s = settleMood(s, 'busy', 300)
    s = settleMood(s, 'idle', 400)
    s = settleMood(s, 'busy', 1400)
    expect(s.shown).toBe('idle')
})

test('settle: a held change shows at exactly MOOD_SETTLE_MS, not before', () => {
    let s = initialSettle('idle', 0)
    s = settleMood(s, 'busy', 0)
    expect(s.shown).toBe('idle')
    s = settleMood(s, 'busy', MOOD_SETTLE_MS - 1)
    expect(s.shown).toBe('idle')
    s = settleMood(s, 'busy', MOOD_SETTLE_MS)
    expect(s.shown).toBe('busy')
})

test('settle: next equal to shown clears pending, and a later hold restarts the full wait', () => {
    let s = initialSettle('idle', 0)
    s = settleMood(s, 'busy', 0)
    s = settleMood(s, 'idle', 500)
    expect(s.pending).toBeNull()
    s = settleMood(s, 'busy', 600)
    s = settleMood(s, 'busy', 600 + MOOD_SETTLE_MS - 1)
    expect(s.shown).toBe('idle')
    s = settleMood(s, 'busy', 600 + MOOD_SETTLE_MS)
    expect(s.shown).toBe('busy')
})
