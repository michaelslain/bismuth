// app/src/outsideCommand.ts
// What this window writes for a command from outside (`bismuth app run`). A cron run's script can send one, and what it had
// the window make is then that run's to put back, not the person's. So such a request carries the command's id, by which
// core knows who sent it (core/src/uiControl.ts). Anything that cannot be told from the person's own stays theirs: only
// the requests below are marked, never the save of a note, which holds what the person typed, unless a mod writes it for the
// command.
import { isBasePath } from '../../core/src/bases/baseFile'
import { diffLeaves, type LeafChange } from './settingsDiff'

const FOR = 'X-Bismuth-For'
/** What a command alone makes, by the route it asks. A calendar sync is not among them: it brings in what the person wrote on
 *  Google, and an undo of that would have the next sync delete it there. */
const MAKES = new Set(['/create', '/daily-note', '/tasks/archive', '/set-setting'])
/** The text that a new base starts with follows right after. */
const SEED_MS = 10_000

/** `hasNotes`: the notes saved now are the command's too. */
type Running = { id: string; hasNotes?: boolean }

/** The command that runs now. */
let now: Running | undefined
/** The bases made for a command, whose first text is still to come. */
const seeds = new Map<string, { id: string; at: number }>()

/** Runs `run` for the command `id`: as far as its first `await`, after which the person's own may run in between. */
export const forCommand = <T>(id: string | undefined, run: () => T): T => during(id === undefined ? undefined : { id }, run)

function during<T>(its: Running | undefined, run: () => T): T {
    const was = now
    now = its
    try {
        return run()
    } finally {
        now = was
    }
}

/** {@link forCommand} for the work of a mod: a note that it saves is made of its own text, not of what the person types. */
export const forModCommand = <T>(id: string | undefined, run: () => T): T => during(id === undefined ? undefined : { id, hasNotes: true }, run)

/** The id of the command that runs now. */
export const commandNow = (): string | undefined => now?.id

/** For what is to be done after an `await`: runs it for the command that runs as this is called. */
export function keepCommand(): <T>(run: () => T) => T {
    const its = now
    return run => during(its, run)
}

/** What a request to `path` with `body` says of the command that has it made. */
export function commandHeaders(path: string, body: unknown): Record<string, string> {
    const file = (body as { path?: unknown } | undefined)?.path
    let id = MAKES.has(path) || (path === '/file' && now?.hasNotes) ? now?.id : undefined
    if (typeof file === 'string' && path === '/file') {
        const seed = seeds.get(file)
        seeds.delete(file)
        if (seed && Date.now() - seed.at < SEED_MS) id ??= seed.id
    }
    return id ? { [FOR]: id } : {}
}

/** The request to `path` with `body` that went out with `headers` worked: the first text of a base it made is still to come.
 *  One that was refused made nothing, and what is saved at that name is the person's. */
export function commandDone(path: string, body: unknown, headers: Record<string, string>): void {
    const file = (body as { path?: unknown } | undefined)?.path
    const id = headers[FOR]
    if (id && path === '/create' && typeof file === 'string' && isBasePath(file)) seeds.set(file, { id, at: Date.now() })
}

/** Which command changed each setting that is not saved yet: they are saved together, a moment later. */
export function settingWriters() {
    let seen: unknown
    const by = new Map<string, string>()
    const keyOf = (path: string[]) => JSON.stringify(path)
    return {
        /** The settings read `current` now. What is another since the last call is of the command that runs, or else the person's. */
        changed(current: unknown): void {
            const id = commandNow()
            for (const { path } of seen === undefined ? [] : diffLeaves(seen, current)) id === undefined ? by.delete(keyOf(path)) : by.set(keyOf(path), id)
            seen = current
        },
        /** `changes` by who made them, as they are saved. */
        take(changes: LeafChange[]): { id: string | undefined; changes: LeafChange[] }[] {
            const idOf = (c: LeafChange) => by.get(keyOf(c.path))
            const groups = [...new Set(changes.map(idOf))].map(id => ({ id, changes: changes.filter(c => idOf(c) === id) }))
            by.clear()
            return groups
        },
    }
}
