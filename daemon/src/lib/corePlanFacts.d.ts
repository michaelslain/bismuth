import type { CoreDenyEntry } from './coreTasks.js'

/** Mirrors core/src/planFacts.ts. */
export type AgendaKind = 'tasks' | 'events'
export const REACT_KINDS: readonly AgendaKind[]

/** File → a print of the dated open tasks and the calendar events in it. */
export type PlanFacts = Record<string, string>

export function planFacts(
    vault: string,
    kinds: readonly AgendaKind[],
    deny: CoreDenyEntry[],
    only?: string[],
): Promise<PlanFacts>

export function isDeniedPath(deny: CoreDenyEntry[], rel: string): boolean
export function factsDiffer(a: PlanFacts, b: PlanFacts): boolean
export function plannedCalendars(vault: string): Promise<(path: string) => boolean>

/** Mirrors core/src/visibilityFilter.ts: those of `paths`, which changed, that `channel` may be told of. `gone`: hidden files that
 *  are no longer there. */
export function shownPaths(vault: string, channel: 'chat' | 'daemon', paths: string[], gone?: CoreDenyEntry[]): Promise<string[]>
