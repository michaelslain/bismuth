// core/src/planMove.ts
// Planned blocks (calendarPlan.ts) follow a move that Bismuth makes: a file that moves gives its tasks new keys, and the
// links that follow it change the words of tasks and blocks elsewhere. Only the move knows what each was before, so it
// brings the state of `bismuth calendar plan` up to date. Putting a daemon's run back does the same (daemonRuns/undo.ts),
// since the state is no part of a run's record. After a move by another program the plan looks for the words.
import { isBasePath } from './bases/basePath'
import { storedTasks } from './bases/storedTasks'
import { parseCalendarFile, type CalendarEvent } from './calendar'
import { blockPrint, calendarKey, isAsWritten, planTasks, readPlanState, shortHash, taskFields, type PlannedBlock, type PlanState, type PlanTask } from './calendarPlan'
import type { FileAccess } from './fileAccess'
import { holdNote } from './noteWriteLock'
import { mayWriteAt } from './outsideWrite'
import { PLAN_STATE_FILE } from './planStateFile'
import { extractTasks } from './taskParse'

/** A file that was moved, or whose links a move changed: its paths and its text before and after. */
export type MovedText = { was: string; now: string; before: string; after: string }

/** What a run that was put back had moved, each from where it was to where it is again. */
export type MovedBack = { from: string; to: string }[]

/** Without the links, of which the last can be cut off with the end of a long text. */
const bare = (text: string): string =>
    text.replace(/\[\[[^\]\n]*(?:\]\]|$)|\]\((?:<[^>\n]*(?:>|$)|(?:[^()\n]|\([^()\n]*\))*)(?:\)|$)/g, '').replace(/…$/, '')

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const stem = (path: string): string => nameOf(path).replace(/(.)(?:\.base\.jsonl|\.[^.]*)$/i, '$1')

function decoded(text: string): string {
    try {
        return decodeURIComponent(text)
    } catch {
        return text // a sign of percent that stands for itself
    }
}

/** The names of the files that the links in `text` lead to, with what follows their last dot and without. */
function linked(text: string): Set<string> {
    const whole = text.replace(/…$/, '')
    const wiki = Array.from(whole.matchAll(/\[\[([^\]|#\n]+)/g), m => m[1].replace(/\\$/, ''))
    const md = Array.from(whole.matchAll(/\]\((?:<([^>\n]*)>|((?:[^()\n]|\([^()\n]*\))*))/g), m => decoded(m[1] ?? m[2].replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '')).replace(/#.*$/, ''))
    return new Set([...wiki, ...md].flatMap(t => [nameOf(t.trim()), stem(t.trim())]))
}

/** Whether `a` and `b` differ in links alone, and in one to something in `moves`. */
function isSameButLinks(a: string, b: string, moves: MovedBack): boolean {
    if (a === b) return true
    const [x, y] = [bare(a), bare(b)]
    const isCut = a.endsWith('…') || b.endsWith('…')
    if (x !== y && !(isCut && (x.startsWith(y) || y.startsWith(x)))) return false
    const [old, now] = [linked(a), linked(b)]
    return moves.some(m => old.has(stem(m.from)) && now.has(stem(m.to)))
}

const isSameEvent = (a: CalendarEvent, b: CalendarEvent, moves: MovedBack): boolean =>
    isSameButLinks(a.title, b.title, moves) &&
    isSameButLinks(a.description ?? '', b.description ?? '', moves) &&
    blockPrint({ ...a, title: '', description: '' }) === blockPrint({ ...b, title: '', description: '' })

/** Each task of the text before with the one that it is after. A move changes links alone, so the tasks stand in the
 *  same order. A run that was put back may have changed anything: first come those with the same words. */
function pairs({ was, now, before, after }: MovedText, back?: MovedBack): [PlanTask, PlanTask][] {
    const [old, next] = [tasksIn(was, before), tasksIn(now, after)]
    if (!back) return old.length === next.length ? old.map((t, i) => [t, next[i]]) : []
    // the keys they would have at the new place tell whether all their words are the same
    const words = new Map(tasksIn(now, before).map((t, i) => [old[i], t.task]))
    const left = [...next]
    const same: [PlanTask, PlanTask][] = []
    const others = old.filter(t => {
        const i = left.findIndex(n => n.task === words.get(t))
        if (i >= 0) same.push([t, left.splice(i, 1)[0]])
        return i < 0
    })
    if (others.length !== left.length) return same
    return [...same, ...others.map((t, i): [PlanTask, PlanTask] => [t, left[i]]).filter(([a, b]) => isSameButLinks(a.text, b.text, back))]
}

const tasksIn = (path: string, text: string): PlanTask[] =>
    planTasks([...(isBasePath(path) ? [] : extractTasks(text, path)), ...storedTasks(text, path)])

function eventsIn(text: string): Map<string, CalendarEvent> {
    try {
        return new Map(parseCalendarFile(text).events.map(e => [e.id, e]))
    } catch {
        return new Map() // no calendar, or one that does not read
    }
}

/** `state` with each block for the task it was for, and as written where only its links changed. The same object when
 *  nothing changed. `back` for a run that was put back. */
export function movedPlans(state: PlanState, files: MovedText[], back?: MovedBack): PlanState {
    const tasks = new Map<string, PlanTask>()
    const notes = new Map<string, string>()
    const calendars = new Map<string, string>()
    const prints = new Map<string, string>()
    const blocks = Object.entries(state.blocks)
    for (const { was, now, ...text } of files) {
        const [before, after] = [text.before, text.after].map(t => t.replace(/^\uFEFF/, ''))
        calendars.set(calendarKey(was), calendarKey(now))
        if (blocks.some(([, b]) => b.note === shortHash(was))) {
            notes.set(shortHash(was), shortHash(now))
            for (const [t, n] of pairs({ was, now, before, after }, back)) tasks.set(t.task, n)
        }
        const own = blocks.filter(([, b]) => b.calendar === calendarKey(was))
        if (before === after || !own.length) continue
        const [old, next] = [eventsIn(before), eventsIn(after)]
        for (const [id, b] of own) {
            const [e, f] = [old.get(id), next.get(id)]
            if (e && f && isAsWritten(e, b) && (!back || isSameEvent(e, f, back))) prints.set(id, blockPrint(f))
        }
    }
    let isChanged = false
    const next = blocks.map(([id, b]): [string, PlannedBlock] => {
        const task = tasks.get(b.task)
        // a task that is done, or in a row that does not read, is still the one of its file
        const now = {
            ...b,
            calendar: calendars.get(b.calendar) ?? b.calendar,
            note: notes.get(b.note) ?? b.note,
            ...(task && { ...taskFields(task), due: b.due }),
            print: prints.get(id) ?? b.print,
        }
        if (JSON.stringify(now) === JSON.stringify(b)) return [id, b]
        isChanged = true
        return [id, now]
    })
    return isChanged ? { v: 1, blocks: Object.fromEntries(next) } : state
}

/** Where a file of the vault was, where the move took it, and where it is today when more moves came since. */
export type MovedFile = { was: string; now: string; today: string }

/** Brings the plan state of the vault up to date with a move of `files`; `changed` holds, by the path of today, the texts
 *  it changed. Does nothing where nothing was planned, or where the state is not this process's to write. */
export async function plansFollow(
    fa: FileAccess,
    root: string,
    files: MovedFile[],
    changed: Map<string, { before: string; after: string }>,
    back?: MovedBack,
): Promise<void> {
    const load = async () => readPlanState(await fa.readNote(root, PLAN_STATE_FILE).catch(() => ''))
    const blocks = Object.values((await load()).blocks)
    if (!blocks.length || !mayWriteAt(`${root}/${PLAN_STATE_FILE}`)) return
    const known = new Set(blocks.flatMap(b => [b.note, b.calendar]))
    const texts: MovedText[] = []
    for (const { was, now, today } of files) {
        const change = changed.get(today)
        if ((was === now && !change) || !known.has(shortHash(was))) continue
        const text = change ?? (await fa.readNote(root, today).then(t => ({ before: t, after: t })).catch(() => undefined))
        if (text) texts.push({ was, now, ...text })
    }
    if (!texts.length) return
    await holdNote(root, PLAN_STATE_FILE, async () => {
        const state = await load()
        const next = movedPlans(state, texts, back)
        if (next !== state) await fa.writeNote(root, PLAN_STATE_FILE, `${JSON.stringify(next)}\n`)
    })
}
