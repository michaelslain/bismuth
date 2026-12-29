// Runtime re-export of core's prints of dated tasks and calendar events. A plain .js file with a hand-written .d.ts so
// the daemon's stricter tsc (noUncheckedIndexedAccess) does not type-check core's transitive imports.
export { factsDiffer, isDeniedPath, planFacts, plannedCalendars, REACT_KINDS } from '../../../core/src/planFacts.ts'
export { shownPaths } from '../../../core/src/visibilityFilter.ts'
