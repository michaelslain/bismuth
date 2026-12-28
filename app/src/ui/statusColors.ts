// app/src/ui/statusColors.ts
// The colour of each known status word (Reading/Doing=gold, To Read/Todo=blue, Finished=green,
// Abandoned=rose). Apart from StatusDot so code that draws nothing (a group's colour, an export run
// by the CLI) can read it without loading a component.
export const STATUS_COLOR: Record<string, string> = {
    reading: 'var(--gold)',
    'to read': 'var(--blue)',
    toread: 'var(--blue)',
    finished: 'var(--green)',
    done: 'var(--green)',
    complete: 'var(--green)',
    abandoned: 'var(--rose)',
    dropped: 'var(--rose)',
    // Task-style statuses: the same two hues as their reading-list twins (todo = not started =
    // blue like "to read"; doing / in progress = underway = gold like "reading").
    todo: 'var(--blue)',
    doing: 'var(--gold)',
    'in progress': 'var(--gold)',
}

/** The colour of a status name in any case, or undefined for a word that is no status. */
export const statusColor = (name: string): string | undefined => {
    const key = name.trim().toLowerCase()
    return Object.hasOwn(STATUS_COLOR, key) ? STATUS_COLOR[key] : undefined
}
