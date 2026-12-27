// app/src/export/calendarHtml.test.ts
import { test, expect, describe } from 'bun:test'
import { calendarHtml } from './calendarHtml'
import { defaultExportOptions } from './options'
import { paletteFor, tintStyle } from './exportTheme'
import type {
    BaseConfig,
    Row,
    ViewConfig,
    ViewResult,
} from '../../../core/src/bases/types'
import type { ExportDeps, ExportOptions } from './types'
import { baseViewHtml } from './baseView'
import { extractTasks } from '../../../core/src/taskParse'
import { taskToRow } from '../../../core/src/bases/taskRow'
import { addDaysISO, todayISO } from '../../../core/src/dates'

const cfg: BaseConfig = { view: { type: 'calendar' } }
const DARK = paletteFor('dark')

function row(note: Record<string, unknown>): Row {
    return {
        file: {
            name: '',
            basename: '',
            path: '',
            folder: '',
            ext: 'md',
            size: 0,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note,
        formula: {},
    }
}

function vr(rows: Row[], view: Partial<ViewConfig> = {}): ViewResult {
    return {
        view: { type: 'calendar', ...view },
        columns: [],
        groups: [{ key: '', rows }],
        summaries: {},
    }
}

function opts(o: Partial<ExportOptions>): ExportOptions {
    return { ...defaultExportOptions(), mode: 'visual', ...o }
}

describe('calendarHtml — month grid', () => {
    // June 2026 starts on a Monday → with weekStartsOnMonday a clean 5-row (35-cell) grid.
    const june = opts({
        calSpan: 'month',
        calStart: '2026-06-15',
        weekStartsOnMonday: true,
    })

    test('emits a 7-wide month grid for the anchor month', () => {
        const { body } = calendarHtml(cfg, vr([]), june, DARK)
        const cells = body.match(/class="exp-cal-cell["\s]/g) ?? [] // not exp-cal-cellevents
        expect(cells.length).toBe(35)
        expect(body).toContain('June 2026')
        expect(body).toContain('exp-cal-month')
    })

    test('places a single-day event in its day cell', () => {
        const { body } = calendarHtml(
            cfg,
            vr([row({ title: 'Dentist', date: '2026-06-10' })]),
            june,
            DARK,
        )
        expect(body).toContain('Dentist')
        expect(body).toContain('exp-cal-chip')
    })

    test('expands a daily recurrence across the whole month', () => {
        const r = row({
            title: 'Standup',
            date: '2026-06-01',
            recurrence: JSON.stringify({
                type: 'daily',
                startDate: '2026-06-01',
                endDate: '2026-06-30',
                seriesId: 's1',
            }),
        })
        const { body } = calendarHtml(cfg, vr([r]), june, DARK)
        const hits = body.match(/Standup/g) ?? []
        expect(hits.length).toBeGreaterThanOrEqual(30) // one chip per in-month day
    })

    test('honors a custom dateField on the view', () => {
        const { body } = calendarHtml(
            cfg,
            vr([row({ title: 'Due thing', due: '2026-06-12' })], {
                dateField: 'due',
            }),
            june,
            DARK,
        )
        expect(body).toContain('Due thing')
    })

    test('empty calStart resolves to the current month', () => {
        const { body } = calendarHtml(
            cfg,
            vr([]),
            opts({ calSpan: 'month', calStart: '' }),
            DARK,
        )
        const MONTHS = [
            'January',
            'February',
            'March',
            'April',
            'May',
            'June',
            'July',
            'August',
            'September',
            'October',
            'November',
            'December',
        ]
        expect(body).toContain(
            `${MONTHS[new Date().getMonth()]} ${new Date().getFullYear()}`,
        )
    })
})

describe('calendarHtml — time grid (week/3day/day)', () => {
    test('week span emits 7 day columns', () => {
        const { body } = calendarHtml(
            cfg,
            vr([]),
            opts({ calSpan: 'week', calStart: '2026-06-15' }),
            DARK,
        )
        const heads = body.match(/class="exp-cal-colhead/g) ?? []
        expect(heads.length).toBe(7)
        expect(body).toContain('exp-cal-time-grid')
    })

    test('3day span emits 3 columns starting at the anchor', () => {
        const { body } = calendarHtml(
            cfg,
            vr([]),
            opts({ calSpan: '3day', calStart: '2026-06-15' }),
            DARK,
        )
        expect((body.match(/class="exp-cal-colhead/g) ?? []).length).toBe(3)
    })

    test('a timed event is absolutely positioned; an all-day event goes to the all-day band', () => {
        const rows = [
            row({
                title: 'Meeting',
                date: '2026-06-15',
                startTime: '09:00',
                endTime: '10:00',
            }),
            row({ title: 'Holiday', date: '2026-06-15' }),
        ]
        const { body } = calendarHtml(
            cfg,
            vr(rows),
            opts({ calSpan: 'day', calStart: '2026-06-15' }),
            DARK,
        )
        expect(body).toContain('exp-cal-block') // timed block
        expect(body).toContain('Meeting')
        expect(body).toContain('exp-cal-allday') // all-day band rendered
        expect(body).toContain('Holiday')
    })
})

describe('calendarHtml — output shape', () => {
    test('returns a body wrapped in .exp-cal plus scoped css', () => {
        const { body, css } = calendarHtml(
            cfg,
            vr([]),
            opts({ calStart: '2026-06-15' }),
            DARK,
        )
        expect(body.startsWith('<div class="exp-cal">')).toBe(true)
        expect(css).toContain('.exp-cal-cell')
        expect(css).toContain('max-width') // overrides the 760px prose column
    })

    test('escapes event titles', () => {
        const { body } = calendarHtml(
            cfg,
            vr([row({ title: '<script>x</script>', date: '2026-06-10' })]),
            opts({ calStart: '2026-06-15' }),
            DARK,
        )
        expect(body).not.toContain('<script>x')
        expect(body).toContain('&lt;script&gt;')
    })

    test('resolves a category NAME to its frontmatter color', () => {
        // category "Work" -> color token "blue" -> concrete hex #8296C6 (no var()/color-mix).
        const rows = [
            row({ title: 'Standup', date: '2026-06-16', category: 'Work' }),
        ]
        const { body } = calendarHtml(
            cfg,
            vr(rows),
            opts({ calStart: '2026-06-15' }),
            DARK,
            [{ name: 'Work', color: 'blue' }],
        )
        expect(body).toContain('#8296C6')
    })

    test('an unmapped category is an outlined event, as in the app (never a raw category name as a color)', () => {
        const rows = [
            row({ title: 'Misc', date: '2026-06-16', category: 'Nonexistent' }),
        ]
        const { body } = calendarHtml(
            cfg,
            vr(rows),
            opts({ calStart: '2026-06-15' }),
            DARK,
            [],
        )
        expect(body).not.toContain('Nonexistent;') // the name is never emitted as a CSS color
        expect(body).toContain(`exp-cal-ghost" style="background:${DARK.border}"`)
    })
})

describe('calendarHtml — the app\'s look', () => {
    const day = opts({ calSpan: 'day', calStart: '2026-06-15' })
    const at = (startTime: string, endTime: string, more: Record<string, unknown> = {}) =>
        row({ title: 'Meeting', date: '2026-06-15', startTime, endTime, ...more })
    const draw = (rows: Row[], o = day, p = DARK) =>
        calendarHtml(cfg, vr(rows), o, p, [
            { name: 'Work', color: 'blue' },
            { name: 'Focus', color: 'rgb(10, 20, 30)' },
        ])
    const mounts = (body: string) =>
        [...body.matchAll(/data-cell-edges="([^"]*)"/g)].map(m => m[1]!.split(' ').sort().join(' '))

    test('every line of the grid is typed by one cell', () => {
        const month = mounts(draw([], opts({ calStart: '2026-06-15' })).body)
        expect(month).toHaveLength(7 + 35)
        expect(month[0]).toBe('bottom left top') // a weekday name
        expect(month[7]).toBe('left') // the header owns the line over the first week
        expect(month[14]).toBe('left top')
        expect(month.at(-1)).toBe('bottom left right top')
        const one = mounts(draw([]).body)
        expect(one).toHaveLength(2 + 24)
        expect(one.slice(0, 3)).toEqual(['bottom left right top', 'bottom left right', 'left right'])
        expect(one.at(-1)).toBe('bottom left right top')
    })
    test('its fonts and sizes are the palette\'s', () => {
        const p = { ...DARK, monoFont: "'Monaspace Neon', monospace", chrome: { ...DARK.chrome, uiPx: 17 } }
        const { css } = draw([], day, p)
        expect(css).toContain(".exp-cal { font-family: 'Monaspace Neon', monospace;")
        expect(css).toContain(`font-family: ${DARK.proseFont}`)
        expect(css).toContain('font-size: 17px')
        expect(css).not.toContain('color-mix(')
    })
    test('an event is framed in its category over a wash of it, whatever way the palette spells colours', () => {
        const p = { ...DARK, bg: 'rgb(0, 0, 0)', tokens: { ...DARK.tokens, blue: 'rgb(100, 100, 200)' } }
        const { body } = draw([at('09:00', '10:00', { category: 'Work' })], day, p)
        expect(body).toContain('style="background:rgb(100, 100, 200)"')
        expect(body).toContain('style="background:rgb(14, 14, 28)"')
    })
    test('an event in two categories splits its frame and names both with a dot', () => {
        const { body } = draw([at('09:00', '10:00', { categories: ['Work', 'Focus'] })])
        expect(body).toContain('linear-gradient(90deg, #8296C6 0%, #8296C6 50%, rgb(10, 20, 30) 50%, rgb(10, 20, 30) 100%)')
        expect(body.match(/class="exp-cal-dot"/g)).toHaveLength(2)
    })
    test('the time reads as the app writes it, and a half-hour block drops it', () => {
        expect(draw([at('14:00', '15:00')]).body).toContain('<span>2:00</span><span>—3:00</span>')
        expect(draw([at('14:00', '14:30')]).body).not.toContain('exp-cal-time"')
    })
    test('a location shows only where the block has room for it under the title', () => {
        const loc = { location: 'Room 4' }
        expect(draw([at('09:00', '09:45', loc)]).body).not.toContain('Room 4')
        expect(draw([at('09:00', '10:00', loc)]).body).toContain('Room 4')
    })
    test('a block laid over another leaves its text in sight', () => {
        const long = at('09:00', '12:00', { title: 'Long', location: 'Room 4' })
        const later = draw([long, at('10:00', '11:00')]).body
        expect(later).toContain('-webkit-line-clamp:1">Long') // the hour above the block that covers it
        expect(later).toContain('Room 4')
        expect(later).not.toContain('padding-right')
        const together = draw([long, at('09:00', '10:00')]).body
        expect(together).toContain('padding-right:calc(50.0% + 5px)')
    })
    test('rows sharing an id take a lane each, and a time that is no time makes an all-day event', () => {
        const same = draw([at('09:00', '10:00', { id: 'a' }), at('09:00', '10:00', { id: 'a' })]).body
        expect(same.match(/exp-cal-block stacked/g)).toHaveLength(1)
        const odd = draw([at('soon', '10:00')]).body
        expect(odd).not.toContain('exp-cal-block')
        expect(odd).toContain('Meeting')
        expect(draw([at('9', '25:00')]).body).toContain('<span>9:00</span></span>')
    })
})

describe('calendarHtml — tasks calendar', () => {
    const today = todayISO()
    const text = [
        `- [ ] ship **the** [[Release|release]] <b> [scheduled ${today}]`,
        `- [x] call the bank [due ${today}]`,
        `- [ ] renew passport [due ${addDaysISO(today, -4)}]`,
        `- [-] sell the desk [due ${today}]`,
        '- [ ] someday',
    ].join('\n')
    const rows = extractTasks(text, 'home.md').map(taskToRow)
    const view = { mode: 'tasks' as const }
    const count = (s: string, re: RegExp) => (s.match(re) ?? []).length
    const spans = (['month', 'week', '3day', 'day'] as const).map(calSpan => opts({ calSpan, calStart: today }))

    test('every span draws the placed tasks, late ones on today, and never a cancelled one', () => {
        for (const o of spans) {
            const { body } = calendarHtml(cfg, vr(rows, view), o, DARK)
            expect(body).toContain('ship <b>the</b> <span class="exp-cal-link">release</span> &lt;b&gt;')
            expect(body).toMatch(/exp-cal-task late.*renew passport.*4d late/)
            expect(body).toContain('<span class="exp-cal-done">call the bank</span>')
            expect(count(body, /class="exp-cal-task[ "]/g)).toBe(3)
            expect(body).not.toContain('sell the desk')
            expect(body).not.toContain('Untitled')
            expect(body).not.toContain('var(--')
        }
    })
    test('the day columns have no hour grid under them', () => {
        const { body } = calendarHtml(cfg, vr(rows, view), spans[1], DARK)
        expect(count(body, /class="exp-cal-colhead/g)).toBe(7)
        expect(body).not.toContain('exp-cal-hour')
    })
    test('a category colour never closes the attribute it is in', () => {
        const color = '#123456" onmouseover="alert(1)'
        const o = { ...view, dateField: 'due' }
        const tasks = calendarHtml(cfg, vr(rows, o), spans[3], DARK, [{ name: 'home', color }])
        expect(tasks.body).toContain('onmouseover=&quot;')
        expect(tasks.body).not.toContain('onmouseover="')
        expect(tintStyle(color, DARK)).not.toContain('"')
    })
    test('dateField pins the day, and a declared category colours the box', () => {
        const { body } = calendarHtml(
            cfg,
            vr(rows, { ...view, dateField: 'due' }),
            spans[3],
            DARK,
            [{ name: 'home', color: '#123456' }],
        )
        expect(body).toContain('call the bank')
        expect(body).not.toContain('ship')
        expect(body).toContain('color:#123456')
    })
    test('on light paper a hue that is text is darkened with the page ink', () => {
        const p = { ...paletteFor('light'), fg: '#000000', accent: '#64c8b4' }
        const { body, css } = calendarHtml(cfg, vr(rows, { ...view, dateField: 'due' }), spans[3]!, p, [{ name: 'home', color: '#ffffff' }])
        expect(body).toContain('color:rgb(179, 179, 179)')
        expect(css).toContain('.exp-cal-link { color: rgb(70, 140, 126); }')
    })
    test('the old spelling of a tasks calendar draws its tasks too', () => {
        const { body } = calendarHtml(cfg, vr(rows, { calendarContent: 'tasks' }), spans[3], DARK)
        expect(count(body, /class="exp-cal-task[ "]/g)).toBe(3)
    })
})

test('a tasks collection exports its stored rows with their status, filters included', async () => {
    const today = todayISO()
    const base = [
        '{"type":"base","view":"calendar","mode":"tasks","filters":"!note.resolved"}',
        `{"description":"open one","scheduled":"${today}"}`,
        `{"description":"done one","status":"done","scheduled":"${today}"}`,
    ].join('\n')
    const deps = { read: async () => base, resolveRows: async () => [] } as unknown as ExportDeps
    const { body } = await baseViewHtml('T.base.jsonl', deps, opts({ calSpan: 'day', calStart: today }), DARK)
    expect(body).toContain('[ ]')
    expect(body).toContain('open one')
    expect(body).not.toContain('done one')
})

describe('calendarHtml — crowded and odd times', () => {
    const day = (rows: Record<string, unknown>[], p = DARK) =>
        calendarHtml(
            cfg,
            vr(rows.map(r => row({ date: '2026-06-15', ...r }))),
            opts({ calSpan: 'day', calStart: '2026-06-15' }),
            p,
        ).body
    const blocks = (body: string) =>
        [...body.matchAll(/exp-cal-block[^>]*top:([\d.]+)px;height:([\d.]+)px;left:calc\(4px \+ \(100% - 8px\) \* (\d+) \/ (\d+)\)/g)].map(
            ([, top, height, lane, lanes]) => ({ top: +top!, height: +height!, lane: +lane!, lanes: +lanes! }),
        )

    test('an event with no end stops where the next one starts', () => {
        const [a, b] = blocks(day([{ title: 'A', startTime: '09:00' }, { title: 'B', startTime: '09:30', endTime: '10:30' }]))
        expect(a!.top + a!.height).toBeLessThanOrEqual(b!.top)
        expect(a!.lanes).toBe(1)
    })
    test('two events that need the same line stand side by side, each a line tall', () => {
        for (const rows of [
            [{ title: 'A', startTime: '09:00' }, { title: 'B', startTime: '09:15', endTime: '10:00' }],
            [{ title: 'Jog', startTime: '07:00', endTime: '07:10' }, { title: 'Physio', startTime: '07:10', endTime: '07:20' }],
        ]) {
            const [a, b] = blocks(day(rows))
            expect([a!.lane, b!.lane, a!.lanes]).toEqual([0, 1, 2])
            for (const x of [a!, b!]) expect(x.height).toBeGreaterThanOrEqual(DARK.chrome.microPx * DARK.chrome.lhSnug + 2)
        }
    })
    test('an end of 24:00 is midnight', () => {
        const body = day([{ title: 'Late', startTime: '20:00', endTime: '24:00' }])
        expect(blocks(body)[0]!.height).toBeCloseTo(4 * 58 - 3)
        expect(body).toContain('8:00</span><span>—12:00')
    })
    test('a start that is no clock time is all-day, not a guess', () => {
        expect(blocks(day([{ title: 'Gig', startTime: '9pm' }]))).toEqual([])
        const pm = day([{ title: 'Gig', startTime: '2:30 PM' }])
        expect(blocks(pm)).toEqual([])
        expect(pm).toContain('Gig')
    })
    test('an event in the last minutes of the day is still a line tall, inside the grid', () => {
        for (const startTime of ['23:50', '23:59']) {
            const [b] = blocks(day([{ title: 'Late', startTime }]))
            expect(b!.height).toBeGreaterThanOrEqual(DARK.chrome.microPx * DARK.chrome.lhSnug + 2)
            expect(b!.top + b!.height).toBeLessThanOrEqual(24 * 58)
        }
    })
    test('larger text gets a taller hour', () => {
        const big = { ...DARK, chrome: { ...DARK.chrome, rowPx: 27 } }
        expect(blocks(day([{ title: 'A', startTime: '01:00', endTime: '02:00' }], big))[0]!.top).toBe(87)
    })
})
