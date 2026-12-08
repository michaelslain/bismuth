// bench/calendarChipWidths.ts — measures, for every event of a calendar base, the day-column width
// its time-grid chip needs to keep its text readable: the chip's longest title word and its start
// time on one line each, never broken mid-glyph, plus the chip's padding and border and the slot's
// inset in the column. The measurements are taken in a real Storybook, so the fonts, sizes and
// spacing are the app's own tokens, not numbers copied into this file.
//
//   bun bench/calendarChipWidths.ts --base http://localhost:6006 --calendar <Calendar.md> [--out f.json]
//
// It prints one JSON object: `{ chrome: {...}, events: [{ date, title, need }] }`, sorted by date.
// `app/src/calendar/gridFit.ts` holds the fitted table these numbers produce (see its header).
import { readFileSync, writeFileSync } from 'node:fs'
import { launchChrome } from './chromeSession'

const arg = (name: string): string | undefined => {
    const i = process.argv.indexOf(`--${name}`)
    return i >= 0 ? process.argv[i + 1] : undefined
}
const base = arg('base') ?? 'http://localhost:6006'
const calendar = arg('calendar')
const out = arg('out')
if (!calendar) {
    console.error('usage: calendarChipWidths.ts --base <storybook url> --calendar <base.md> [--out f.json]')
    process.exit(2)
}

type Ev = { title: string; date: string; startTime?: string }

/** The events of a `type: base` calendar note: the YAML list after its frontmatter. */
function readEvents(path: string): Ev[] {
    const text = readFileSync(path, 'utf8')
    const body = text.replace(/^---\n[\s\S]*?\n---\n/, '')
    const list = Bun.YAML.parse(body) as Ev[] | null
    return (list ?? []).filter(e => e && typeof e.title === 'string' && e.startTime)
}

const events = readEvents(calendar!).sort((a, b) =>
    `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`),
)

const s = await launchChrome({ label: 'chipwidths', width: 1400, height: 900 })
const { page } = s
await page('Page.navigate', {
    url: `${base}/iframe.html?id=calendar-weekview--default&viewMode=story`,
})

const probe = (evs: Ev[]) => `(async () => {
    const evs = ${JSON.stringify(evs)}
    for (let i = 0; i < 200; i++) {
        if (document.querySelector('[data-testid="event-chip"]')) break
        await new Promise(r => setTimeout(r, 50))
    }
    await document.fonts.ready
    // A timed chip in the hourly grid: its slot is the chip's parent.
    const chip = [...document.querySelectorAll('[data-testid="event-chip"]')]
        .find(c => c.parentElement && getComputedStyle(c.parentElement).position === 'absolute'
            && !c.querySelector('[data-untimed]'))
    if (!chip) return { error: 'no timed in-grid chip in the story' }
    const head = chip.firstElementChild
    const startEl = head.firstElementChild.firstElementChild
    const titleEl = [...chip.children].find(el => el !== head && getComputedStyle(el).whiteSpace === 'normal')
    if (!titleEl) return { error: 'no title in the chip' }
    const slot = chip.parentElement
    const col = slot.parentElement
    const cs = getComputedStyle(chip)
    const px = v => parseFloat(v) || 0
    const chipChrome = px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth)
    // The slot is inset from its column on both sides (TimeGridEvent's left/width calc).
    const sr = slot.getBoundingClientRect(), cr = col.getBoundingClientRect()
    const slotInset = (cr.width - sr.width) + 0
    const ctx = document.createElement('canvas').getContext('2d')
    const font = el => { const c = getComputedStyle(el); return c.fontStyle + ' ' + c.fontWeight + ' ' + c.fontSize + ' ' + c.fontFamily }
    const titleFont = font(titleEl), timeFont = font(startEl)
    const w = (f, t) => { ctx.font = f; return ctx.measureText(t).width }
    const clock = t => { const [h, m] = t.split(':').map(Number); return (h % 12 || 12) + ':' + String(m).padStart(2, '0') }
    return {
        chrome: { chipChrome, slotInset, titleFont, timeFont, sampleStart: startEl.textContent },
        events: evs.map(e => {
            const word = Math.max(0, ...e.title.split(/\\s+/).filter(Boolean).map(x => w(titleFont, x)))
            const time = w(timeFont, clock(e.startTime))
            return { date: e.date, title: e.title, word, time, need: Math.ceil(chipChrome + slotInset + Math.max(word, time)) }
        }),
    }
})()`

const r = await page('Runtime.evaluate', {
    expression: probe(events),
    awaitPromise: true,
    returnByValue: true,
})
s.close()
const value = r.result?.value
if (!value || value.error) {
    console.error(value?.error ?? JSON.stringify(r))
    process.exit(1)
}
const json = JSON.stringify(value, null, 1)
if (out) writeFileSync(out, json)
console.log(JSON.stringify({ chrome: value.chrome, n: value.events.length }))
