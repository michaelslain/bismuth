// core/src/planFacts.ts
// What a cron with `reactTo:` watches: a short print of the dated open tasks and of the calendar events in each
// file, so that a change to either can be told from any other edit of the same note. The daemon reaches it through
// daemon/src/lib/corePlanFacts.js.
import { agendaOf, type AgendaKind } from './planFactsText'
import { calendarKey, readPlanState } from './calendarPlan'
import { listBases, listMarkdown, readNote } from './files'
import { mapWithConcurrency } from './concurrency'
import { PLAN_STATE_FILE } from './planStateFile'
import { isDeniedPath, type DenyEntry } from './visibilityFilter'

export { isDeniedPath } from './visibilityFilter'
export { REACT_KINDS, type AgendaKind } from './planFactsText'

/** File → print. A file with nothing to watch is left out. */
export type PlanFacts = Record<string, string>

const READ_CONCURRENCY = 32

const isWatched = (rel: string): boolean =>
    /\.md$|\.base\.jsonl$/i.test(rel) && !rel.split('/').some(part => part.startsWith('.'))

/** The prints of the whole vault, or of `only` those files. A path in `only` that is gone or has nothing to watch is
 *  absent from the result. Files in `deny` are never read. */
export async function planFacts(
    vault: string,
    kinds: readonly AgendaKind[],
    deny: DenyEntry[],
    only?: string[],
): Promise<PlanFacts> {
    const paths = only
        ? only.filter(isWatched)
        : [...(await listMarkdown(vault)), ...(await listBases(vault))].filter(isWatched)
    const state = readPlanState(await readNote(vault, PLAN_STATE_FILE).catch(() => ''))
    const out: PlanFacts = {}
    await mapWithConcurrency(paths.sort(), READ_CONCURRENCY, async rel => {
        if (isDeniedPath(deny, rel)) return
        const text = await readNote(vault, rel).catch(() => undefined)
        const print = text === undefined ? undefined : agendaOf(rel, text, kinds, state)
        if (print) out[rel] = print
    })
    return out
}

/** Whether two sets of prints differ. A file that was only renamed is no difference. */
export function factsDiffer(a: PlanFacts, b: PlanFacts): boolean {
    const list = (f: PlanFacts) => Object.values(f).sort().join('\n')
    return list(a) !== list(b)
}

/** A test for whether a file is a calendar that `bismuth calendar plan` put blocks in. */
export async function plannedCalendars(vault: string): Promise<(path: string) => boolean> {
    const state = readPlanState(await readNote(vault, PLAN_STATE_FILE).catch(() => ''))
    const keys = new Set(Object.values(state.blocks).map(b => b.calendar))
    return path => keys.has(calendarKey(path))
}
