// app/src/export/calendarHtml.ts
// Static HTML of a calendar base, the "visual" export of its view: the live calendar (month grid, or
// day columns over hours) as a string html2canvas can rasterize and a saved .html opens standalone.
// Pure (no DOM, no Solid). Its look is calendarCss.ts; every cell carries a mount the app types the
// `+ - | =` grid into (ui/ascii/cellEdgesMount.ts).
//
// Everything the two calendars must agree on is the live one's own code: rowToEvent maps a row,
// recurrence and month cells come from the shared date helpers, layoutDay places a day's events, and
// a tasks calendar's rows are placed by placeRows (late ones on today, cancelled ones nowhere) with
// no hour grid under them.
import { expandRecurrence, addDays } from '../../../core/src/bases/recurrence'
import { todayISO } from '../../../core/src/dates'
import {
    formatGutterHour,
    formatTime,
    monthGrid as monthCells,
    pad2,
    parseLocalDate,
    rangeLabel,
    startOfWeek,
    weekdayNames,
} from '../calendar/dates'
import { rowToEvent } from '../bases/calendarSerialize'
import type { CalendarEvent } from '../calendar/types'
import { categoryBands, categoryOverflow, eventCategoryNames, MAX_BANDS } from '../calendar/categoryColor'
import { allDayOn, eventMinutes, layoutDay, MINUTES_PER_DAY, sortDayEvents, timedOn, type DayLayoutItem } from '../calendar/components/views/timeGridLayout'
import type { AsciiEdge } from '../ui/ascii/AsciiCellEdges'
import { cellEdgesHtml } from '../ui/ascii/cellEdgesMount'
import { escapeAttr, escapeHtml } from '../htmlEscape'
import { resolveColor } from './exportTheme'
import { CALLOUT_HUE_SHARE } from '../editor/callout'
import { mixColors } from './cssColor'
import { calendarCss, CHIP_FRAME_PX, hourPx, TIME_LINE } from './calendarCss'
import type { ExportCategory } from './baseTable'
import { parseTaskInline } from '../bases/taskInline'
import { placeRows, type PlacedTask } from '../calendar/taskPlacement'
import { taskCategoryColors, taskCategoryName, taskCategoryNames } from '../calendar/taskCategory'
import { viewMode, type BaseConfig, type Row, type ViewResult } from '../../../core/src/bases/types'
import type { ExportOptions, ThemePalette, CalSpan } from './types'

interface CalCtx {
    p: ThemePalette
    military: boolean
    /** The literal colours of an event's declared categories, in its own order. */
    colorsOf: (e: CalendarEvent) => string[]
}

// ---- events ----------------------------------------------------------------------------

/** `h`, `h:m` or `hh:mm` (seconds dropped) as `hh:mm`; undefined for anything else, so an event with no
 *  readable start is all-day. `24:00` is a time of day only as an end. */
function clockTime(t: string | undefined, end = false): string | undefined {
    const [, h, m = '0'] = /^\s*(\d{1,2})(?::(\d{1,2})(?::\d{1,2})?)?\s*$/.exec(t ?? '') ?? []
    if (h === undefined || +m > 59) return undefined
    return +h < 24 || (end && +h === 24 && +m === 0) ? `${pad2(+h)}:${pad2(+m)}` : undefined
}

/** Events as dated occurrences within [rangeStart, rangeEnd], recurrence expanded. */
function occurrencesIn(
    events: CalendarEvent[],
    rangeStart: string,
    rangeEnd: string,
): CalendarEvent[] {
    return events.flatMap(e =>
        e.recurrence
            ? expandRecurrence(e.recurrence, rangeStart, rangeEnd).map(date => ({ ...e, date }))
            : e.date >= rangeStart && e.date <= rangeEnd
              ? [e]
              : [],
    )
}

/** A category or link hue as letters. The live hues are made for the app's ground, so on light paper
 *  they are darkened with the page's ink, as a callout's word is. */
const textInk = (color: string, p: ThemePalette): string =>
    p.scheme === 'light' ? (mixColors(color, p.fg, CALLOUT_HUE_SHARE) ?? color) : color

/** An event's place in the hour grid: the block, and the part of it no later lane is laid over. */
type Slot = DayLayoutItem & {
    /** px from the block's top that its text may fill */
    textHeight: number
    /** percent of the block's width a lane beside its text covers */
    coveredPct: number
}

const hhmm = (min: number): string => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`

/** One day's timed events in the hour grid, each at least a line of text tall. The live grid lets a
 *  short event, or one with no end, run under the next; here the first ends where the next one starts,
 *  and two that need the same line take lanes. */
function dayLayout(timed: CalendarEvent[], p: ThemePalette): DayLayoutItem[] {
    const hour = hourPx(p)
    const lineMin = Math.ceil(((p.chrome.microPx * p.chrome.lhSnug + CHIP_FRAME_PX) / hour) * 60)
    const spans = timed.map(eventMinutes)
    const drawn = timed.map((e, i) => {
        const { startMin, endMin } = spans[i]!
        const next = Math.min(...spans.map(s => s.startMin).filter(s => s > startMin))
        // the last minutes of a day hold no line: such an event is drawn a little early, inside the grid
        const start = Math.min(startMin, MINUTES_PER_DAY - lineMin)
        const end = Math.max(e.endTime ? endMin : Math.min(endMin, next), start + lineMin)
        return { ...e, startTime: hhmm(start), endTime: hhmm(Math.min(end, MINUTES_PER_DAY)) }
    })
    return layoutDay(drawn, hour * 24).map((item, i) => ({ ...item, event: timed[i]! }))
}

/** The live grid lays a later lane over the one behind it, whose text a click then opens. A page has
 *  no click: the text keeps above the first block laid over it, or beside it when that one starts
 *  before a time and a title line fit. */
function slotsOf(layout: DayLayoutItem[], p: ThemePalette): Slot[] {
    const least = CHIP_FRAME_PX + p.chrome.microPx * TIME_LINE + p.chrome.uiProsePx * p.chrome.lhSnug
    return layout.map(item => {
        const over = layout.filter(
            o => o.lane > item.lane && o.top < item.top + item.height && o.top + o.height > item.top,
        )
        const beside = over.filter(o => o.top - item.top < least).map(o => o.lane)
        const below = over.filter(o => o.top - item.top >= least).map(o => o.top - item.top)
        const width = item.lanes - item.lane
        return {
            ...item,
            textHeight: Math.min(item.height, ...below),
            coveredPct: beside.length ? (100 * (item.lanes - Math.min(...beside))) / width : 0,
        }
    })
}

/** One event as the live EventChip draws it. `slot` is its place in the hour grid, which fixes the
 *  height, so the title is clamped to the lines left beside the time and the location. */
function chipHtml(e: CalendarEvent, ctx: CalCtx, slot?: Slot): string {
    const { p, military } = ctx
    const colors = ctx.colorsOf(e).map(escapeAttr)
    const compact = !!slot?.compact
    const time =
        e.startTime && !slot?.short
            ? `<span class="exp-cal-time"><span>${escapeHtml(formatTime(e.startTime, military))}</span>${
                  e.endTime && !compact ? `<span>—${escapeHtml(formatTime(e.endTime, military))}</span>` : ''
              }</span>`
            : ''
    const more = categoryOverflow(colors)
    const dots =
        colors.length > 1
            ? `<span class="exp-cal-dots">${colors
                  .slice(0, MAX_BANDS)
                  .map(c => `<span class="exp-cal-dot" style="background:${c}"></span>`)
                  .join('')}${more ? `<span>+${more}</span>` : ''}</span>`
            : ''
    let clamp = ''
    let location = e.location && !compact ? `<div class="exp-cal-loc">${escapeHtml(e.location)}</div>` : ''
    if (slot && !compact) {
        const line = p.chrome.uiProsePx * p.chrome.lhSnug
        const locLine = p.chrome.nanoPx * 1.3
        const room = slot.textHeight - CHIP_FRAME_PX - (time ? p.chrome.microPx * TIME_LINE : 0)
        if (room < line + locLine) location = ''
        const lines = Math.max(1, Math.floor((room - (location ? locLine : 0)) / line))
        clamp = ` style="-webkit-line-clamp:${lines}"`
    }
    const title = `<div class="exp-cal-chiptitle"${clamp}>${escapeHtml(e.title || 'Untitled')}</div>`
    const inner = compact
        ? time + title + dots
        : `<div class="exp-cal-chiphead">${time || title}${dots}</div>${time ? title : ''}${location}`
    const frame = colors.length > 1 ? categoryBands(colors, 90)! : (colors[0] ?? p.border)
    const chipStyle = [
        colors.length && `background:${mixColors(colors[0]!, p.bg, 0.14) ?? p.bg}`,
        slot?.coveredPct && `padding-right:calc(${slot.coveredPct.toFixed(1)}% + 5px)`,
    ].filter(Boolean)
    return (
        `<div class="exp-cal-frame${colors.length ? '' : ' exp-cal-ghost'}" style="background:${frame}">` +
        `<div class="exp-cal-chip${compact ? ' compact' : ''}"${chipStyle.length ? ` style="${chipStyle.join(';')}"` : ''}>${inner}</div></div>`
    )
}

// ---- tasks register ----------------------------------------------------------------------

/** One day's chips, given its ISO date. */
type DayChips = (date: string) => string

/** A task's description as the grid shows it: bold and italic drawn, links and tags by name. */
function taskTextHtml(src: string): string {
    return parseTaskInline(src)
        .map(seg => {
            if (seg.kind === 'bold') return `<b>${escapeHtml(seg.text)}</b>`
            if (seg.kind === 'italic') return `<i>${escapeHtml(seg.text)}</i>`
            if (seg.kind === 'text') return escapeHtml(seg.text)
            return `<span class="exp-cal-link">${escapeHtml(seg.kind === 'tag' ? `#${seg.name}` : seg.label)}</span>`
        })
        .join('')
}

function taskChipHtml(t: PlacedTask, color: string | undefined, p: ThemePalette): string {
    const { note } = t.row
    const char = typeof note.statusChar === 'string' && note.statusChar ? note.statusChar : note.resolved ? 'x' : ' '
    const hue = color ?? (/[xX/]/.test(char) ? p.accent : undefined)
    const ink = hue && textInk(hue, p)
    const late = t.late > 0 ? ` <span class="exp-cal-late">${t.late}d late</span>` : ''
    return (
        `<div class="exp-cal-task${t.late > 0 ? ' late' : ''}">` +
        `<span class="exp-cal-box"${ink ? ` style="color:${escapeAttr(ink)}"` : ''}>[${escapeHtml(char)}]</span>` +
        `<span class="exp-cal-tasktext"><span${note.resolved ? ' class="exp-cal-done"' : ''}>${taskTextHtml(String(note.description ?? ''))}</span></span>${late}</div>`
    )
}

function taskChips(
    rows: Row[],
    view: ViewResult['view'],
    p: ThemePalette,
    categories: ExportCategory[],
): DayChips {
    const field = view.categoryField
    const placed = placeRows(rows, todayISO(), view.dateField, undefined, field)
    const declared = categories.flatMap(c => (c.color ? [{ name: c.name, color: c.color }] : []))
    const colors = taskCategoryColors(taskCategoryNames(rows, field), declared)
    // The export document has no theme variables: `var(--teal)` becomes the palette's own teal.
    const colorOf = (t: PlacedTask) => {
        const css = colors.get(taskCategoryName(t.row, field) ?? '')
        return css && resolveColor(/^var\(--([\w-]+)\)$/.exec(css)?.[1] ?? css, p)
    }
    return date => (placed.get(date) ?? []).map(t => taskChipHtml(t, colorOf(t), p)).join('')
}

// ---- grids -----------------------------------------------------------------------------

// Each boundary is typed by one cell, as in the live views: a cell types its top and left, the last
// column its right, the last row its bottom, and a header's bottom is the heavy `=`.
const edges = (...on: (AsciiEdge | false)[]): AsciiEdge[] => on.filter(e => e !== false)

const headEdges = (last: boolean): string =>
    cellEdgesHtml(edges('top', 'left', 'bottom', last && 'right'), true)

/** A day of the month; today's in the accent disc. */
const dayNumber = (date: Date, today: boolean): string =>
    today ? `<span class="exp-cal-disc">${date.getDate()}</span>` : String(date.getDate())

function monthGrid(dayChips: DayChips, anchor: Date, mondayFirst: boolean): string {
    const cells = monthCells(anchor.getFullYear(), anchor.getMonth(), mondayFirst)
    const today = todayISO()
    const names = weekdayNames(mondayFirst)
        .map((d, i) => `<div class="exp-cal-dayname">${escapeHtml(d)}${headEdges(i === 6)}</div>`)
        .join('')
    const days = cells
        .map(({ date, inMonth }, i) => {
            const iso = todayISO(date)
            const isToday = iso === today
            return (
                `<div class="exp-cal-cell${inMonth || isToday ? '' : ' out'}">` +
                `<div class="exp-cal-num">${dayNumber(date, isToday)}</div>` +
                `<div class="exp-cal-cellevents">${dayChips(iso)}</div>` +
                cellEdgesHtml(edges(i >= 7 && 'top', 'left', i % 7 === 6 && 'right', i >= cells.length - 7 && 'bottom')) +
                `</div>`
            )
        })
        .join('')
    return `<div class="exp-cal-month"><div class="exp-cal-names">${names}</div><div class="exp-cal-grid">${days}</div></div>`
}

/** The day headers over the row of `above` cells (all-day events, or a tasks calendar's tasks). */
function dayRows(above: DayChips, days: Date[], gutter: string): string {
    const today = todayISO()
    const isLast = (i: number) => i === days.length - 1
    const heads = days.map((d, i) => {
        const isToday = todayISO(d) === today
        const weekday = escapeHtml(d.toLocaleString(undefined, { weekday: 'short' }))
        return `<div class="exp-cal-colhead${isToday ? ' today' : ''}">${weekday} ${d.getMonth() + 1}/${dayNumber(d, isToday)}${headEdges(isLast(i))}</div>`
    })
    const cells = days.map(
        (d, i) =>
            `<div class="exp-cal-allday">${above(todayISO(d))}${cellEdgesHtml(edges('left', isLast(i) && 'right', 'bottom'))}</div>`,
    )
    return (
        `<div class="exp-cal-row exp-cal-heads" style="--days:${heads.length}">${gutter}${heads.join('')}</div>` +
        `<div class="exp-cal-row">${gutter}${cells.join('')}</div>`
    )
}

/** The week, 3-day and day spans of a tasks calendar: one tall cell per day under its header. */
const taskStrip = (chips: DayChips, days: Date[]): string =>
    `<div class="exp-cal-time-grid exp-cal-taskstrip">${dayRows(chips, days, '')}</div>`

const HOURS = Array.from({ length: 24 }, (_, h) => h)

function slotHtml(item: Slot, ctx: CalCtx): string {
    const { lane, lanes } = item
    const at = (share: number) => `(100% - 8px) * ${share} / ${lanes}`
    return (
        `<div class="exp-cal-block${lane ? ' stacked' : ''}" style="top:${item.top.toFixed(1)}px;height:${item.height.toFixed(1)}px;` +
        `left:calc(4px + ${at(lane)});width:calc(${at(lanes - lane)});z-index:${lane + 1}">${chipHtml(item.event, ctx, item)}</div>`
    )
}

function timeGrid(occ: CalendarEvent[], days: Date[], ctx: CalCtx): string {
    const today = todayISO()
    const labels = HOURS.map(h => `<div class="exp-cal-hourlabel"><span>${formatGutterHour(h, ctx.military)}</span></div>`).join('')
    const columns = days.map((d, i) => {
        const iso = todayISO(d)
        const last = i === days.length - 1
        const hours = HOURS.map(
            h => `<div class="exp-cal-hour">${cellEdgesHtml(edges(h > 0 && 'top', 'left', last && 'right', h === 23 && 'bottom'))}</div>`,
        ).join('')
        const slots = slotsOf(dayLayout(timedOn(occ, iso), ctx.p), ctx.p).map(item => slotHtml(item, ctx)).join('')
        return `<div class="exp-cal-colbody${iso === today ? ' today' : ''}">${hours}${slots}</div>`
    })
    const allDay: DayChips = iso => allDayOn(occ, iso).map(e => chipHtml(e, ctx)).join('')
    return (
        `<div class="exp-cal-time-grid">${dayRows(allDay, days, '<div class="exp-cal-gutter"></div>')}` +
        `<div class="exp-cal-row"><div class="exp-cal-gutter">${labels}</div>${columns.join('')}</div></div>`
    )
}

/** The days a span shows, first to last. A month's are its whole-week grid. */
function spanDays(anchor: Date, span: CalSpan, mondayFirst: boolean): Date[] {
    if (span === 'month')
        return monthCells(anchor.getFullYear(), anchor.getMonth(), mondayFirst).map(c => c.date)
    const start = span === 'week' ? startOfWeek(anchor, mondayFirst) : anchor
    return Array.from({ length: span === 'week' ? 7 : span === '3day' ? 3 : 1 }, (_, i) => addDays(start, i))
}

/**
 * Render a calendar view to an HTML body fragment + a scoped CSS block (injected into the
 * export document head). `opts.calStart` anchors the grid (empty = today); `opts.calSpan`
 * picks month / week / 3day / day; `opts.weekStartsOnMonday` aligns the week.
 */
export function calendarHtml(
    _config: BaseConfig,
    vr: ViewResult,
    opts: ExportOptions,
    palette: ThemePalette,
    categories: ExportCategory[] = [],
): { body: string; css: string } {
    const rows = vr.groups.flatMap(g => g.rows)
    const anchor = opts.calStart ? parseLocalDate(opts.calStart) : new Date()
    const { calSpan: span, weekStartsOnMonday: mondayFirst } = opts
    const days = spanDays(anchor, span, mondayFirst)
    let grid: string
    if (viewMode(vr.view) === 'tasks') {
        const chips = taskChips(rows, vr.view, palette, categories)
        grid = span === 'month' ? monthGrid(chips, anchor, mondayFirst) : taskStrip(chips, days)
    } else {
        const declared = new Map(categories.flatMap(c => (c.color ? [[c.name, c.color] as const] : [])))
        const ctx: CalCtx = {
            p: palette,
            military: opts.militaryTime,
            colorsOf: e =>
                eventCategoryNames(e).flatMap(name =>
                    declared.has(name) ? [resolveColor(declared.get(name), palette)] : [],
                ),
        }
        // a lane is looked up by id, so two rows that share one still get their own
        const events = rows.map((r, i): CalendarEvent => {
            const e = rowToEvent(r, i, vr.view)
            return { ...e, id: String(i), startTime: clockTime(e.startTime), endTime: clockTime(e.endTime, true) }
        })
        const occ = occurrencesIn(events, todayISO(days[0]), todayISO(days[days.length - 1]))
        const chips: DayChips = iso =>
            sortDayEvents(occ.filter(e => e.date === iso)).map(e => chipHtml(e, ctx)).join('')
        grid = span === 'month' ? monthGrid(chips, anchor, mondayFirst) : timeGrid(occ, days, ctx)
    }
    const title = escapeHtml(rangeLabel(anchor, span, mondayFirst).long)
    return {
        body: `<div class="exp-cal"><div class="exp-cal-title">${title}</div>${grid}</div>`,
        css: calendarCss(palette, textInk(palette.accent, palette)),
    }
}
