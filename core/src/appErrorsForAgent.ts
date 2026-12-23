// core/src/appErrorsForAgent.ts
// What an agent reads of the error log (appErrors.ts). An error can quote the line it failed on or name the
// file, and the log is machine-wide, so an entry of a vault that hides anything loses every free text.
import { statSync } from 'node:fs'
import { appErrorsPath, type AppErrorEntry } from './appErrors'
import { buildDenyPaths, closedToThisShell, hidesAnything, type VisibilityChannel } from './visibility'

export const WITHHELD = 'withheld: this vault hides notes from ai, and an error can quote one'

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

/** `entries` as `channel` may read them. A vault that cannot be read, or an entry that names none, counts
 *  as one that hides notes. */
export async function errorsForAgent(entries: AppErrorEntry[], channel: VisibilityChannel): Promise<AppErrorEntry[]> {
    const open = new Map<string, boolean>()
    for (const vault of new Set(entries.map(e => e.vault)))
        if (vault)
            open.set(vault, await buildDenyPaths(vault, channel).then(d => !hidesAnything(d), () => false))
    return entries.map(e => (e.vault && open.get(e.vault) ? e : withheld(e)))
}
