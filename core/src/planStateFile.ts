// core/src/planStateFile.ts
/** Where `bismuth calendar plan` keeps what it planned, in the vault. A run's record leaves it out: put back together with
 *  the calendar, it would say that nothing was ever planned, and the next run would plan all of it again. */
export const PLAN_STATE_FILE = '.daemon/calendar-plan.json'
