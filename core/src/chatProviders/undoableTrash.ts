// The undo window a deleted chat of another backend waits in before it is erased for good.
import { CHAT_TRASH_TTL_MS } from '../chatLogs'

/** A trash for chat ids: `trash` takes the ids `isId` accepts and runs `erase` on each, with the
 *  further arguments given to it, once the window ends; `restore` takes ids back before then.
 *  `pending` holds the ids still waiting, for a list to leave out. */
export function undoableTrash<A extends unknown[]>(
    isId: (id: string) => boolean,
    erase: (id: string, ...args: A) => Promise<unknown>,
) {
    const pending = new Map<string, ReturnType<typeof setTimeout>>()
    return {
        pending: pending as ReadonlyMap<string, unknown>,
        /** Returns the ids taken. */
        trash(ids: string[], ...args: A): string[] {
            const taken = ids.filter(isId)
            for (const id of taken) {
                clearTimeout(pending.get(id))
                const timer = setTimeout(() => {
                    pending.delete(id)
                    void erase(id, ...args).catch(() => {})
                }, CHAT_TRASH_TTL_MS)
                // A pending delete never keeps a process alive on its own.
                ;(timer as { unref?: () => void }).unref?.()
                pending.set(id, timer)
            }
            return taken
        },
        /** Returns the ids restored. */
        restore(ids: string[]): string[] {
            const back = ids.filter(id => pending.has(id))
            for (const id of back) {
                clearTimeout(pending.get(id))
                pending.delete(id)
            }
            return back
        },
    }
}
