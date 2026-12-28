/**
 * A `wait` for relaunchNotice (updateNotice.ts) that returns at once, for a test that counts a notice down
 * without the seconds. It throws after `limit` calls: the notice waits as long as anything reads as busy, and
 * with a wait that takes no time that is an endless loop that no test timeout can stop.
 */
export function instantWait(onWait?: () => void, limit = 50): () => Promise<void> {
    let calls = 0
    return async () => {
        if (++calls > limit)
            throw new Error(`the notice waited ${limit} times: a relay session or a chat turn left by another test reads as busy`)
        onWait?.()
    }
}
