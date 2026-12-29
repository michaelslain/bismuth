// cli/src/noteOwn.ts
// What the person does here to a cron or process stays when a cron run that is going on ends. An agent's change does not,
// unless the command that made it asked the person (core/src/daemon.ts).
import { relative, resolve } from 'node:path'
import { noteDefinition, noteDefinitions, noteEdit, notingWrites, type SetKey } from '../../core/src/definitionNotes'
import { worksForAgent } from '../../core/src/outsideWrite'

const relOf = (vault: string, path: string) => relative(resolve(vault), resolve(vault, path))

/** `text` is the whole of what they saved, null for what they deleted, and left out where it is to be read from the file. */
export function noteOwn(vault: string, path: string, text?: string | null): void {
    if (worksForAgent()) return
    const rel = relOf(vault, path)
    if (text === undefined) noteDefinitions(vault, [rel])
    else noteDefinition(vault, rel, text)
}

/** They changed a part of `before`, which made it `text`: nothing but the settings in `keys`, where those are given. */
export function noteOwnEdit(vault: string, path: string, before: string, text: string, keys?: SetKey[]): void {
    if (!worksForAgent()) noteEdit(vault, relOf(vault, path), before, text, keys)
}

/** Runs `run`, with which they write or move `paths`, and notes each change as it is made. */
export function notingOwn<T>(vault: string, paths: string[], run: () => Promise<T>): Promise<T> {
    return worksForAgent() ? run() : notingWrites(vault, paths.map(p => relOf(vault, p)), run)
}
