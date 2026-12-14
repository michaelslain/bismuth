// bench/calendarChipWidths.ts — measures, for every event of a calendar base and every dated task
// of a vault, the narrowest day column in which its chip reads whole. Reading whole means:
//   - the whole title shows: no word broken, no line clamped or cut off by the block's height;
//   - an event's start time fits on one line;
//   - the title is on one line, or on lines of at least TITLE_FLOOR characters, the floor
//     TaskChip.module.css gives a title before anything may narrow it into a ribbon.
// Each one is laid out in a real chip cloned from a Storybook week (an event at the height its
// duration gives it), so the fonts, spacing and line clamps are the app's own.
//
//   bun bench/calendarChipWidths.ts --base http://localhost:6006 --calendar <Calendar.md>
//       --tasks <output of `bismuth task list`, as a file> [--out f.json]
//
// It prints both tables as `[column width, how many need it]`, the width each grid takes over at,
// and how often the picks fitted on the oldest 70% agree with those fitted on the newest 30%.
// `app/src/calendar/gridFit.ts` holds the tables. `--out` gets every measurement.
import { readFileSync, writeFileSync } from 'node:fs'
import { launchChrome } from './chromeSession'
import { fitGrid, type ChipNeeds } from '../app/src/calendar/gridFit'
import { eventMinutes, ghostBox } from '../app/src/calendar/components/views/timeGridLayout'

const arg = (name: string): string | undefined => {
    const i = process.argv.indexOf(`--${name}`)
    return i >= 0 ? process.argv[i + 1] : undefined
}
const base = arg('base') ?? 'http://localhost:6006'
const calendar = arg('calendar')
const tasksFile = arg('tasks')
const out = arg('out')
if (!calendar || !tasksFile) {
    console.error('usage: calendarChipWidths.ts --base <storybook url> --calendar <base.md> --tasks <task list.json> [--out f.json]')
    process.exit(2)
}

type Ev = { title: string; date: string; startTime?: string; endTime?: string }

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

/** The tasks a calendar can draw: those with a day. A link reads as its label, as the chip shows it. */
const tasks = (JSON.parse(readFileSync(tasksFile!, 'utf8')).tasks as { description: string; due?: string; scheduled?: string }[])
    .map(t => ({
        date: t.scheduled ?? t.due ?? '',
        title: t.description
            .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'),
    }))
    .filter(t => t.date && t.title.trim())
    .sort((a, b) => a.date.localeCompare(b.date))

/** TaskChip.module.css's `.title` min-width. */
const TITLE_FLOOR = 22

const s = await launchChrome({ label: 'chipwidths', width: 1400, height: 900 })
const { page } = s
/** What the probe lays out: the block's height in the grid, and whether it is one of the short
 *  blocks that drop their time. */
const blocks = events.map(e => {
    const { startMin, endMin } = eventMinutes(e)
    const [h, m] = e.startTime!.split(':').map(Number)
    return {
        date: e.date,
        title: e.title,
        height: ghostBox(startMin, endMin).height,
        short: endMin - startMin <= 30,
        clock: `${h % 12 || 12}:${String(m).padStart(2, '0')}`,
    }
})

/** Shared by both probes: text widths, the title's readable measure, and the narrowest column. */
const TOOLS = `
    const ruler = document.createElement('canvas').getContext('2d')
    const width = (el, text) => {
        const c = getComputedStyle(el)
        ruler.font = c.fontStyle + ' ' + c.fontWeight + ' ' + c.fontSize + ' ' + c.fontFamily
        return ruler.measureText(text).width
    }
    const measureOf = (title, text) => Math.max(
        ...text.split(/\\s+/).map(w => width(title, w)),
        Math.min(width(title, text), width(title, '0') * ${TITLE_FLOOR}),
    )
    const narrowest = fits => {
        let lo = 20, hi = 1200
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (fits(mid)) hi = mid
            else lo = mid + 1
        }
        return lo
    }
    const until = async find => {
        for (let i = 0; i < 400 && !find(); i++) await new Promise(r => setTimeout(r, 50))
        await document.fonts.ready
    }`

const eventProbe = `(async () => {
    const evs = ${JSON.stringify(blocks)}
    ${TOOLS}
    const slots = () => [...document.querySelectorAll('[data-testid="time-grid-event"]')]
    await until(() => slots().length)
    const untimed = s => !!s.querySelector('[data-untimed]')
    // One lane wide, so the clone's inset is a lone event's; one category, so it has no dots.
    const pick = short => slots().find(s => untimed(s) === short && s.style.zIndex === '1'
        && !s.querySelector('[aria-hidden="true"]') && s.offsetWidth > s.parentElement.offsetWidth * 0.9
        && (short || s.offsetHeight > 60))
    const samples = { true: pick(true), false: pick(false) }
    if (!samples.true || !samples.false) return { error: 'no lone short and long block in the story' }
    const column = document.createElement('div')
    column.style.cssText = 'position:relative;height:1728px'
    samples.false.parentElement.appendChild(column)
    return evs.map(e => {
        const slot = samples[e.short].cloneNode(true)
        slot.style.top = '0px'
        slot.style.height = e.height + 'px'
        column.replaceChildren(slot)
        const chip = slot.firstElementChild
        const head = chip.firstElementChild
        const title = e.short ? head.firstElementChild : head.nextElementSibling
        title.textContent = e.title
        const measure = measureOf(title, e.title)
        const time = e.short ? null : head.firstElementChild
        const clock = time ? width(time, e.clock) : 0
        const need = narrowest(w => {
            column.style.width = w + 'px'
            return title.scrollWidth <= title.clientWidth && title.scrollHeight <= title.clientHeight + 1
                && title.offsetTop + title.offsetHeight <= chip.clientHeight + 1
                && title.clientWidth + 1 >= measure && (!time || time.clientWidth + 1 >= clock)
        })
        return { date: e.date, title: e.title, need }
    })
})()`

const taskProbe = `(async () => {
    const tasks = ${JSON.stringify(tasks)}
    ${TOOLS}
    const sample = () => document.querySelector('[data-testid="allday-cell"] [data-testid="task-chip-title"]')
    await until(sample)
    if (!sample()) return { error: 'no task chip in the story' }
    const cell = sample().closest('[data-testid="allday-cell"]').cloneNode(true)
    cell.style.cssText = 'flex:none'
    document.querySelector('[data-testid="allday-cell"]').parentElement.replaceChildren(cell)
    const title = cell.querySelector('[data-testid="task-chip-title"]')
    return tasks.map(t => {
        title.textContent = t.title
        const measure = measureOf(title, t.title)
        const need = narrowest(w => {
            cell.style.width = w + 'px'
            return title.clientWidth + 1 >= measure
        })
        return { date: t.date, title: t.title, need }
    })
})()`

type Measured = { date: string; title: string; need: number }

async function measure(story: string, expression: string): Promise<Measured[]> {
    await page('Page.navigate', { url: `${base}/iframe.html?id=${story}&viewMode=story` })
    await Bun.sleep(2000)
    const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    const value = r.result?.value
    if (Array.isArray(value)) return value
    s.close()
    console.error(value?.error ?? JSON.stringify(r))
    process.exit(1)
}

const table = (rows: Measured[]): ChipNeeds => {
    const by = new Map<number, number>()
    for (const { need } of rows) by.set(need, (by.get(need) ?? 0) + 1)
    return [...by].sort((a, b) => a[0] - b[0])
}

const measured = {
    events: await measure('calendar-weekview--busy-week', eventProbe),
    tasks: await measure('bases-calendarview--week-with-tasks', taskProbe),
}
s.close()
if (out) writeFileSync(out, JSON.stringify(measured, null, 1))

for (const [name, rows] of Object.entries(measured)) {
    const needs = table(rows)
    console.log(`${name} (${rows.length}): ${JSON.stringify(needs)}`)
    let last = ''
    for (let w = 100; w <= 3000; w++) {
        const grid = fitGrid(w, needs)
        if (grid !== last) console.log(`  ${grid} from ${w}px`)
        last = grid
    }
    const cut = Math.floor(rows.length * 0.7)
    const [older, newer] = [table(rows.slice(0, cut)), table(rows.slice(cut))]
    let agree = 0
    for (let w = 200; w <= 1600; w++) if (fitGrid(w, older) === fitGrid(w, newer)) agree++
    console.log(`  oldest 70% and newest 30% agree on ${((agree / 1401) * 100).toFixed(1)}% of widths from 200 to 1600px`)
}
