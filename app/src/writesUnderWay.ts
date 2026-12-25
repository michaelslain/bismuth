// The writes sent to the backend and not answered yet, whoever sent them, so a window about to close can
// wait for them (quitSave.ts).
const out = new Set<Promise<unknown>>()
let sent = 0

export function trackWrite<T>(write: Promise<T>): Promise<T> {
    sent++
    const done = write.then(
        () => void out.delete(done),
        () => void out.delete(done),
    )
    out.add(done)
    return write
}

let lost = 0
/** A write failed that nobody sends again: what was typed for it is on no disk and in no editor. */
export const writeLost = (): void => void lost++
export const writesLost = () => lost

/** How many writes were sent so far. */
export const writesSent = () => sent

/** Resolves once every write now under way has landed or failed. */
export const writesLanded = async (): Promise<void> => void (await Promise.all(out))
