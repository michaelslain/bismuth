// core/src/appErrorsForAgent.ts
// What an agent reads of the error log (appErrors.ts). An error can quote the line it failed on or name the
// file, so an entry whose text names or quotes something its vault hides loses every free text. The log is
// machine-wide, so each entry is judged against its own vault (hiddenInTexts.ts); one that cannot be judged
// loses them too.
import { statSync } from 'node:fs'
import { appErrorsPath, type AppErrorEntry } from './appErrors'
import { hiddenSet } from './hiddenInChats'
import { textsHoldingHidden } from './hiddenInTexts'
import { closedToThisShell, type VisibilityChannel } from './visibility'

export const WITHHELD = 'withheld: this error names or quotes a note hidden from ai, or cannot be checked against the hidden notes'

/** A stack line that only says where code was: `    at f (http://…:1:2)` in Chrome and Bun, `f@http://…:1:2`
 *  in WebKit. */
const FRAME = /^\s+at (?:async )?(?:[^()]* \()?(?:[a-z][\w+.-]*:\/\/|\/)\S+:\d+:\d+\)?$|^(?:global code|module code|[^\s@]*)@[a-z][\w+.-]*:\/\/\S+:\d+:\d+$/
/** A request line core logs: a method and a route. */
const ROUTE = /^[A-Z]+ \/[a-z/-]*$/

/** Whether this shell may not open the log at all: the sandbox of an agent in a vault that hides notes.
 *  macOS refuses the file; Linux puts a device in its place, which would read as an empty log. */
export function errorLogClosed(): boolean {
    const path = appErrorsPath()
    if (closedToThisShell(path)) return true
    const st = statSync(path, { throwIfNoEntry: false })
    return st !== undefined && !st.isFile()
}

/** The stack's frames. Chrome and Bun print the message above them, and a line of it can look like one: with
 *  an error's `cause`, the message is only part of what was reported. */
function framesOf({ message, stack }: AppErrorEntry): string {
    if (!stack) return ''
    const at = stack.indexOf(message)
    // a clipped message cannot be told from the frames below it
    if (at === -1 && message.endsWith('…')) return ''
    const below = at === -1 ? stack : stack.slice(at + message.length)
    return below.split('\n').filter(l => FRAME.test(l) && !message.includes(l.trim())).join('\n')
}

function withheld(e: AppErrorEntry): AppErrorEntry {
    const frames = framesOf(e)
    return {
        ts: e.ts,
        kind: e.kind,
        message: WITHHELD,
        ...(frames && { stack: frames }),
        ...(e.where && ROUTE.test(e.where) && { where: e.where }),
        ...(e.vault && { vault: e.vault }),
        ...(e.build && { build: e.build }),
    }
}

/** Every free text of an entry. Its vault is left out: a folder above it can share its name with a hidden one. */
const textOf = ({ message, stack, where, source }: AppErrorEntry): string =>
    [message, stack, where, source].filter(Boolean).join('\n')

/** `entries` as `channel` may read them. An entry of a vault that cannot be read, or one that names none, is
 *  withheld. */
export async function errorsForAgent(entries: AppErrorEntry[], channel: VisibilityChannel): Promise<AppErrorEntry[]> {
    const open = new Set<AppErrorEntry>()
    for (const vault of new Set(entries.map(e => e.vault))) {
        if (!vault) continue
        const own = entries.filter(e => e.vault === vault)
        try {
            // a vault that is not there says nothing of what it hides
            if (!statSync(vault).isDirectory()) continue
            const held = textsHoldingHidden(
                await hiddenSet(vault, channel),
                own.map((e, i) => ({ id: String(i), text: textOf(e) })),
            )
            own.forEach((e, i) => void (held.has(String(i)) || open.add(e)))
        } catch {
            // every entry of this vault stays withheld
        }
    }
    return entries.map(e => (open.has(e) ? e : withheld(e)))
}
