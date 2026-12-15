// A move made outside the app (`bismuth move`, through app control's `path-moved`): the same steps
// the file tree takes before its own move. Pending edits to the old path are saved first, or they
// would land there after the move and bring it back; then `bismuth-moved` repoints the open tabs.
import { flushEditorsAtOrUnder, flushSidecarsAtOrUnder } from '../editorRegistry'

/** `{ from, to }` from a `path-moved` command's args, or the error to reply with. */
export function parseMoveArgs(args: Record<string, unknown> | undefined): { from: string; to: string } | string {
    const from = args?.from
    const to = args?.to
    if (typeof from !== 'string' || !from || typeof to !== 'string' || !to)
        return 'path-moved requires a from and a to path'
    if (from === to) return 'path-moved needs two different paths'
    return { from, to }
}

export async function applyExternalMove(from: string, to: string, target: EventTarget = window): Promise<void> {
    await Promise.all([flushEditorsAtOrUnder(from), flushSidecarsAtOrUnder(from)])
    target.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from, to } }))
}
