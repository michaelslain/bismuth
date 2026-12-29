// core/src/processChange.ts
// A change of a background process that an agent's command asks the person for (outsideWrite.ts): a process runs a
// command of its own, outside every sandbox, so adding, switching and deleting one is theirs to allow. What they allow is
// the change of the definition as it read then: one that reads otherwise by the time the command runs is asked about again.
import { createHash } from 'node:crypto'
import { isOnIn, processSettings } from './definitionHead'
import { AppError } from './error'
import { withEnabled } from './seededCronSwitch'
import { vaultPlace, type ProcessAction, type ProcessChange } from './outsideWrite'

/** The change of the process `name` in the file `base`, which reads `text` now, or will when it is made. */
export function processChange(vault: string, { action, name, base, text }: { action: ProcessAction; name: string; base: string; text: string }): ProcessChange {
    const print = createHash('sha256').update(text).digest('hex')
    // as it will be: what the person allows is what runs
    const after = action === 'on' || action === 'off' ? switched(text, action === 'on') : text
    return { vault: vaultPlace(vault), path: `.daemon/processes/${base}.md`, landing: `process:${action}:${base}:${print}`, action, name: name.trim(), definition: processSettings(after) }
}

/** The text of a process with its `enabled` line set. Only that line is written again: a new layout of the others could
 *  read otherwise to the daemon. Throws where the daemon would still not take it as `isOn`. */
export function switched(text: string, isOn: boolean): string {
    const after = withEnabled(text, isOn)
    if (isOnIn(after) !== isOn || isOnIn(withEnabled(after, !isOn)) === isOn) throw new AppError('EINVAL', 'its settings hold more than one `enabled` line, so it cannot be switched: open its file and leave one', 409)
    return after
}

/** What the change is, after "to" or "wants to". */
export const CHANGE_WORDS: Record<ProcessAction, string> = {
    create: 'add a background process',
    on: 'turn on a background process',
    off: 'turn off a background process',
    delete: 'delete a background process',
}

export const isProcessAction = (v: unknown): v is ProcessAction => typeof v === 'string' && Object.hasOwn(CHANGE_WORDS, v)
