// core/src/planFactsText.ts
// The print of one file's tasks and events for planFacts.ts. Pure.
import { readBaseConfigRaw } from './bases/baseFile'
import { keepsTasks, storedTasks } from './bases/storedTasks'
import { calendarKey, eventsAsDrawn, flatConfig, isForgottenBlock, isUntouchedBlock, shortHash, type PlanState } from './calendarPlan'
import { isCalendarBase, parseCalendarFile } from './calendar'
import { todayISO } from './dates'
import { extractTasks } from './taskParse'

/** What a cron can react to. */
export const REACT_KINDS = ['tasks', 'events'] as const
export type AgendaKind = (typeof REACT_KINDS)[number]

/** Open tasks that carry a date, by their words and fields, from a note's checkbox lines and a base's own rows. Where
 *  they stand in the file is no part of it. */
function taskLines(rel: string, text: string): string[] {
    const inNote = /\.md$/i.test(rel) && text.includes('[') ? extractTasks(text, rel) : []
    return [...inNote, ...storedTasks(text, rel)]
        .filter(t => t.status !== 'done' && t.status !== 'cancelled' && (t.due || t.scheduled || t.start))
        .map(t => JSON.stringify(['t', t.description, t.due, t.scheduled, t.start, t.priority, t.recurrence]))
}

/** The events of a calendar by what decides when time is taken. A planned block that stands as it was planned is left
 *  out and one that was deleted is named, so a run's own plan is no change and what the person does to it is. */
function eventLines(rel: string, text: string, state: PlanState): string[] {
    const config = readBaseConfigRaw(text)
    if (!config || !isCalendarBase(config) || flatConfig(config).mode === 'tasks' || keepsTasks(text)) return []
    let events
    try {
        events = eventsAsDrawn(config, parseCalendarFile(text).events)
    } catch {
        // half written or broken: no print of what it holds, so mending it is a change
        return ['unreadable']
    }
    const today = todayISO()
    const here = new Set(events.map(e => e.id))
    const deleted = Object.entries(state.blocks)
        .filter(([id, b]) => b.calendar === calendarKey(rel) && !b.pending && !here.has(id))
        .map(([id]) => `gone ${id}`)
    return events
        .filter(e => !isUntouchedBlock(e, state) && !isForgottenBlock(e, state, today))
        .map(e => JSON.stringify(['e', e.title, e.date, e.startTime, e.endTime, e.recurrence]))
        .concat(deleted)
}

/** The print of one file, or undefined when it holds nothing of `kinds`. */
export function agendaOf(
    rel: string,
    text: string,
    kinds: readonly AgendaKind[],
    state: PlanState,
): string | undefined {
    const lines = [
        ...(kinds.includes('tasks') ? taskLines(rel, text) : []),
        ...(kinds.includes('events') ? eventLines(rel, text, state) : []),
    ]
    return lines.length ? shortHash(lines.sort().join('\n')) : undefined
}
