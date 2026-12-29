// `bismuth calendar plan`: the free time, the tasks with a due date and the planned blocks of a calendar, and one
// checked write that sets those blocks. The rules are core/src/calendarPlan.ts; this reads and writes around them.
import type { CommandMap } from '../types'
import { bool, fail, flag, out, positionals, positive, requireVault } from '../args'
import { resolveBasePath } from '../baseResolve'
import { FRONTMATTER_RE, readBaseConfigRaw, unreadableRows } from '../../../core/src/bases/baseFile'
import { keepsTasks, mayKeepEvents, mayKeepTasks, storedTasks } from '../../../core/src/bases/storedTasks'
import { isCalendarBase, parseCalendarFile, serializeCalendarFile, type ParsedCalendar } from '../../../core/src/calendar'
import {
    applyPlan,
    doneTimes,
    eventsAsDrawn,
    flatConfig,
    forgetDeleted,
    hasOwnColumns,
    planProblems,
    planTasks,
    planView,
    PLANNED_FOR,
    readEntries,
    readHours,
    readPlanState,
    readWeekdays,
    refreshState,
    savePlan,
    type PlanEntry,
    type PlanInput,
    type PlanState,
    type PlanWindow,
} from '../../../core/src/calendarPlan'
import { todayISO } from '../../../core/src/dates'
import { createError } from '../../../core/src/error'
import { listBases, listMarkdown, readNote, writeNote } from '../../../core/src/files'
import { askTogether, holdChecks, holdNote } from '../../../core/src/noteWriteLock'
import { PLAN_STATE_FILE } from '../../../core/src/planStateFile'
import { readAllNotes } from '../../../core/src/readAllNotes'
import { extractTasks } from '../../../core/src/taskParse'
import { buildDenyPaths } from '../../../core/src/visibility'
import { agentDenyEntries, isDeniedPath } from '../../../core/src/visibilityFilter'
import { TASK_CALENDAR_HINT } from './calendar'

const FLAGS = ['days', 'hours', 'weekdays', 'gap', 'set', 'again', 'vault', 'memory', 'pretty']
const DEFAULTS = { days: 14, hours: '09:00-18:00', weekdays: 'mon-fri' }

type Calendar = { path: string; text: string; parsed: ParsedCalendar }
type VaultRead = {
    calendars: Calendar[]
    /** Calendars whose events are not in the file, or cannot be read, and bases with task rows that cannot. */
    notRead: ({ calendar: string; why: string } | { base: string; why: string })[]
    broken: string[]
    notes: PlanInput['notes']
    tasks: ReturnType<typeof planTasks>
    done: string[]
}

function windowFrom(args: string[]): PlanWindow {
    const unknown = args.find(a => /^--[a-z]/.test(a) && !FLAGS.includes(a.slice(2).split('=')[0]))
    if (unknown) fail(`${unknown.split('=')[0]} is not a flag of calendar plan`)
    for (const name of ['days', 'hours', 'weekdays', 'gap'])
        if (flag(args, name) === undefined && bool(args, name)) fail(`--${name} needs a value`)
    const days = positive(args, 'days') ?? DEFAULTS.days
    if (days > 90) fail('--days goes up to 90')
    const hours = readHours(flag(args, 'hours') ?? DEFAULTS.hours)
    if (!hours) fail('--hours is HH:MM-HH:MM, or several with a comma: 09:00-12:00,13:00-18:00')
    const weekdays = readWeekdays(flag(args, 'weekdays') ?? DEFAULTS.weekdays)
    if (!weekdays) fail('--weekdays is like mon-fri or mon,wed,sat')
    const gap = flag(args, 'gap') === '0' ? 0 : positive(args, 'gap')
    if (gap !== undefined && gap > 120) fail('--gap goes up to 120 minutes')
    const now = new Date()
    return { today: todayISO(now), minute: now.getHours() * 60 + now.getMinutes(), days, hours, weekdays, gap }
}

/** Whether a base file whose config does not parse may be a calendar, whose events nobody can tell then. */
const mayBeCalendar = (path: string, text: string): boolean =>
    /\.base\.jsonl$/i.test(path) ? text.trim() !== '' : /(^|[\s{,])(view|type):\s*["']?calendar\b/m.test(FRONTMATTER_RE.exec(text)?.[2] ?? '') || mayKeepEvents(text)

/** Every calendar and open task the caller may see. */
async function readVault(vault: string): Promise<VaultRead> {
    const deny = await agentDenyEntries(vault)
    const paths = [...(await listMarkdown(vault)), ...(await listBases(vault))]
        .filter(p => !isDeniedPath(deny, p))
        .sort()
    const read: VaultRead = { calendars: [], notRead: [], broken: [], notes: { seen: paths, someHidden: deny.length > 0 }, tasks: [], done: [] }
    const found: Parameters<typeof planTasks>[0] = []
    // a block whose task may stand in such a base stays where it is
    const unread: string[] = []
    const tasksLost = (base: string, why: string) => {
        unread.push(base)
        read.notRead.push({ base, why })
    }
    read.notes.unread = unread
    const broken = (path: string, why: string) => {
        read.broken.push(path)
        read.notRead.push({ calendar: path, why })
    }
    const noteFailed = (path: string, err: unknown) => {
        if (/\.base\.jsonl$/i.test(path) && (err as NodeJS.ErrnoException)?.code !== 'ENOENT') broken(path, 'the file cannot be read')
    }
    for (const { rel: path, content: text } of await readAllNotes(vault, paths, noteFailed)) {
        if (/\.md$/i.test(path)) found.push(...extractTasks(text, path))
        const config = readBaseConfigRaw(text)
        if (!config || (/\.md$/i.test(path) && Object.keys(config).length === 0)) {
            if (mayBeCalendar(path, text)) broken(path, 'its settings do not parse')
            else if (/\.base\.jsonl$/i.test(path)) tasksLost(path, 'the file is empty')
            else if (mayKeepTasks(text)) tasksLost(path, 'its settings do not parse, so its tasks are left out')
            continue
        }
        if (keepsTasks(text)) {
            found.push(...storedTasks(text, path))
            if (unreadableRows(text)) tasksLost(path, 'some of its rows cannot be read, so their tasks are left out')
            continue
        }
        if (!isCalendarBase(config) || flatConfig(config).mode === 'tasks') continue
        if (flatConfig(config).source !== undefined) {
            read.notRead.push({ calendar: path, why: 'it draws notes, not events of its own' })
            continue
        }
        try {
            const parsed = parseCalendarFile(text)
            read.calendars.push({ path, text, parsed })
        } catch (e) {
            broken(path, e instanceof Error ? e.message : String(e))
        }
    }
    read.tasks = planTasks(found)
    read.done = doneTimes(found)
    return read
}

/** Ends the command by throwing, so that a hold it is under is let go. */
function refuse(message: string): never {
    throw createError('BAD_REQUEST', message)
}

/** The calendar that was named, else the one that holds planned blocks, else the one with the most events. */
function pick(vault: string, given: string | undefined, read: VaultRead): Calendar {
    if (given) {
        const path = resolveBasePath(vault, given)
        const found = read.calendars.find(c => c.path === path)
        if (found && !hasOwnColumns(found.parsed.frontmatter)) return found
        if (found) refuse(`${path} keeps its dates in columns of its own, so nothing can be planned into it`)
        const why = read.notRead.find(c => 'calendar' in c && c.calendar === path)?.why
        refuse(why ? `${path} cannot be planned into: ${why}` : `${path} is no calendar with events: ${TASK_CALENDAR_HINT}`)
    }
    const planned = (c: Calendar) => c.parsed.events.filter(e => e.extra?.[PLANNED_FOR]).length
    const best = read.calendars
        .filter(c => !hasOwnColumns(c.parsed.frontmatter))
        .sort((a, b) => planned(b) - planned(a) || b.parsed.events.length - a.parsed.events.length)[0]
    if (!best && read.broken.length) refuse(`${read.broken.join(', ')} cannot be read, so nothing can be planned: fix the file first`)
    return best ?? refuse('there is no calendar to plan into: `bismuth calendar create <path>` makes one')
}

function inputFor(window: PlanWindow, read: VaultRead, calendar: Calendar, state: PlanState): PlanInput {
    const rest = read.calendars.filter(c => c !== calendar)
    const input = {
        window,
        tasks: read.tasks,
        done: read.done,
        calendar: calendar.path,
        events: calendar.parsed.events,
        others: rest.flatMap(c => eventsAsDrawn(c.parsed.frontmatter, c.parsed.events)),
        otherCalendars: rest.map(c => c.path),
        notes: read.notes,
        state,
    }
    return { ...input, state: refreshState(input) }
}

const loadState = async (vault: string): Promise<PlanState> =>
    readPlanState(await readNote(vault, PLAN_STATE_FILE).catch(() => ''))
const saveState = (vault: string, state: PlanState): Promise<void> =>
    writeNote(vault, PLAN_STATE_FILE, `${JSON.stringify(state)}\n`)

function entriesFrom(raw: string): PlanEntry[] {
    let json: unknown
    try {
        json = JSON.parse(raw)
    } catch {
        fail('--set is not valid JSON')
    }
    const read = readEntries(json)
    return 'entries' in read ? read.entries : fail(`nothing was planned: ${read.problems.join('; ')}`)
}

/** Check and write a plan while nobody else writes the calendar. Everything is read again under the hold, so what the
 *  person changed since the plan was thought out is judged as it is now. */
async function setPlan(vault: string, path: string, window: PlanWindow, entries: PlanEntry[]) {
    await askTogether(holdChecks(vault, [PLAN_STATE_FILE, path]))
    return holdNote(vault, PLAN_STATE_FILE, () =>
        holdNote(vault, path, async () => {
            const read = await readVault(vault)
            if (read.broken.length)
                refuse(`nothing was planned: ${read.broken.join(', ')} cannot be read, so a block could cover one of its events; fix the file first`)
            const calendar = pick(vault, path, read)
            // an ai that may read this calendar and not a task's note is not to find the task here
            for (const channel of ['chat', 'daemon'] as const) {
                const denied = await buildDenyPaths(vault, channel)
                if (isDeniedPath(denied, path)) continue
                read.tasks = read.tasks.map(t => (isDeniedPath(denied, t.note) ? { ...t, private: true as const } : t))
            }
            const saved = await loadState(vault)
            const input = inputFor(window, read, calendar, saved)
            const problems = planProblems(input, entries)
            if (problems.length) refuse(`nothing was planned: ${problems.join('; ')}`)
            const { frontmatter, format } = calendar.parsed
            const r = applyPlan(input, frontmatter, entries)
            if (r.added.length + r.moved.length + r.removed.length > 0) {
                await savePlan(r, input.state, {
                    state: state => saveState(vault, state),
                    calendar: () =>
                        writeNote(vault, path, serializeCalendarFile(r.frontmatter, r.events, format, calendar.text), {
                            mustExist: true,
                        }),
                })
            } else if (JSON.stringify(r.after) !== JSON.stringify(saved)) await saveState(vault, r.after)
            return r
        }),
    )
}

/** Let the tasks whose blocks were deleted be planned again. The calendar is read under the hold, so a block that
 *  another plan is writing is not taken for a deleted one. */
async function forgetTakenOff(vault: string, path: string, window: PlanWindow): Promise<void> {
    await askTogether(holdChecks(vault, [PLAN_STATE_FILE, path]))
    await holdNote(vault, PLAN_STATE_FILE, () =>
        holdNote(vault, path, async () => {
            const read = await readVault(vault)
            const input = inputFor(window, read, pick(vault, path, read), await loadState(vault))
            await saveState(vault, forgetDeleted(input.state, path, input.events))
        }),
    )
}

export const commands: CommandMap = {
    'calendar plan': {
        summary:
            'Plan open tasks into the free time of a calendar. Prints the free time, the tasks with a due date and the planned blocks; --set writes the blocks, checked first: nothing in the past, after a due date, over another event or closer to one than --gap minutes. Without <basePath>: the calendar with planned blocks, else the one with the most events',
        usage: `[<basePath>] [--days ${DEFAULTS.days}] [--hours ${DEFAULTS.hours}] [--weekdays ${DEFAULTS.weekdays}] [--gap 0] [--set '[{"task":"<key>","date":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM"}]'] [--again]`,
        run: async args => {
            const vault = requireVault(args)
            const window = windowFrom(args)
            const [given, more] = positionals(args, ['again', 'pretty'])
            if (more !== undefined) fail(`one calendar at a time: ${more} was given too`)
            const raw = flag(args, 'set')
            if (raw === undefined && bool(args, 'set')) fail('--set needs a JSON list')
            const entries = raw === undefined ? undefined : entriesFrom(raw)
            const read = await readVault(vault)
            const calendar = pick(vault, given, read)
            if (bool(args, 'again')) await forgetTakenOff(vault, calendar.path, window)
            if (!entries) {
                const saved = await loadState(vault)
                const input = inputFor(window, read, calendar, saved)
                // only bookkeeping: a plan can be read where it cannot be saved
                if (input.state !== saved)
                    await holdNote(vault, PLAN_STATE_FILE, async () => {
                        const now = await loadState(vault)
                        const next = refreshState({ ...input, state: now })
                        if (next !== now) await saveState(vault, next)
                    }).catch(() => {})
                const view = planView(input)
                out({ ...view, ...(read.notRead.length ? { notRead: read.notRead } : {}) }, args)
                return
            }
            const r = await setPlan(vault, calendar.path, window, entries)
            const line = (e: { title: string; date: string; startTime?: string; endTime?: string }) => ({
                title: e.title,
                date: e.date,
                start: e.startTime,
                end: e.endTime,
            })
            out(
                {
                    ok: true,
                    calendar: calendar.path,
                    added: r.added.map(line),
                    moved: r.moved.map(m => ({ ...line(m.event), from: m.from })),
                    removed: r.removed.map(line),
                    kept: r.kept,
                },
                args,
            )
        },
    },
}
