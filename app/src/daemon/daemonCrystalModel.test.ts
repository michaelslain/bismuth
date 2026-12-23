import { test, expect } from 'bun:test'
import {
    crystalLines,
    deriveMood,
    moodLabel,
    motionTickMs,
    initialSettle,
    settleMood,
    MOOD_SETTLE_MS,
    type DaemonMood,
    type MoodInput,
} from './daemonCrystalModel'

const SIZES = [14, 16, 22, 112]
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

const draw = (m: DaemonMood, px = 16, tick = 0) => crystalLines(m, px, tick)
const lit = (m: DaemonMood, tick: number, px = 16) => draw(m, px, tick).map(l => l.alpha === 1)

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

test('the six states a person can see all draw differently, at every size', () => {
    const seen: DaemonMood[] = ['asleep', 'idle', 'busy', 'talking', 'alert', 'hurt']
    for (const px of SIZES)
        expect(new Set(seen.map(m => JSON.stringify(draw(m, px)))).size).toBe(seen.length)
})

test('off keeps every other terrace, ready is lit, and someone typing changes nothing', () => {
    for (const px of SIZES) expect(draw('asleep', px)).toEqual(draw('idle', px).filter((_, i) => i % 2 === 0))
    expect(draw('idle').every(l => l.alpha === 1)).toBe(true)
    expect(draw('listening')).toEqual(draw('idle'))
})

test('working lights one terrace at a time, going outward', () => {
    expect([0, 1, 2, 3].map(t => lit('busy', t))).toEqual([
        [false, true, false],
        [true, false, false],
        [false, false, true],
        [false, true, false],
    ])
})

test('replying grows outward from the pit', () => {
    expect([0, 1, 2, 3].map(t => lit('talking', t))).toEqual([
        [false, false, true],
        [false, true, true],
        [true, true, true],
        [false, false, true],
    ])
})

test('a lit terrace of a working or replying crystal is filled up to the next one', () => {
    for (const m of ['busy', 'thinking', 'talking'] as const)
        for (const l of draw(m, 112, 3)) expect(l.solid).toBe(l.alpha === 1)
    const band = draw('busy')[1]
    expect(band.d).toBe(draw('idle')[1].d + draw('idle')[2].d)
})

test('pages to review fill all but the rim, and only a failure breaks an outline', () => {
    expect(draw('alert').map(l => l.solid)).toEqual([false, true, true])
    expect(draw('idle').some(l => l.solid)).toBe(false)
    expect(draw('hurt')[0].d).not.toContain('Z')
    expect(draw('alert').every(l => l.d.endsWith('Z'))).toBe(true)
})

test('only working and replying move', () => {
    for (const m of ['asleep', 'idle', 'listening', 'alert', 'hurt'] as const)
        expect(motionTickMs(m, 1)).toBeNull()
    for (const m of ['busy', 'thinking', 'talking'] as const)
        expect(motionTickMs(m, 1)).toBeGreaterThanOrEqual(600)
})

test('the clock follows the motion scale: off at 0, slower above 1, never faster', () => {
    const base = motionTickMs('busy', 1)!
    expect(motionTickMs('busy', 0)).toBeNull()
    expect(motionTickMs('busy', -1)).toBeNull()
    expect(motionTickMs('busy', 2)).toBe(base * 2)
    expect(motionTickMs('busy', 0.25)).toBe(base)
    expect(motionTickMs('busy', Number.NaN)).toBe(base)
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
