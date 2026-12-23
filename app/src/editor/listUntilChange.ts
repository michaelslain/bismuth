/** A list fetched on first use and again after each change, behind a sync getter (CodeMirror
 *  completion sources run synchronously). The getter returns what has landed so far, so a popup
 *  shows the last list while the next one is in flight. A failed fetch is retried on the next use. */
export function listUntilChange<T>(
    load: () => Promise<T[]>,
    onChange: (changed: () => void) => unknown,
): () => T[] {
    let list: T[] = []
    let stale = true
    let asked = 0
    let shown = 0
    onChange(() => {
        stale = true
    })
    return () => {
        if (stale) {
            stale = false
            const ask = ++asked
            load().then(
                next => {
                    if (ask < shown) return // a later fetch already landed
                    shown = ask
                    list = next
                },
                () => {
                    stale = true
                },
            )
        }
        return list
    }
}
