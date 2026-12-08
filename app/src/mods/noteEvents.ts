// app/src/mods/noteEvents.ts: a note was opened or saved. The editor emits, the mod runtime
// listens and forwards the event to the mods that declare the hook. No JSX.
import type { ModHook } from '../../../core/src/mods/types'

export type NoteEvent = { kind: ModHook; path: string; text: string }

const listeners = new Set<(e: NoteEvent) => void>()

export function emitNoteEvent(e: NoteEvent): void {
    for (const cb of [...listeners]) {
        try {
            cb(e)
        } catch {
            // one listener failing must not stop the rest
        }
    }
}

/** Returns the unsubscribe. */
export function onNoteEvent(cb: (e: NoteEvent) => void): () => void {
    listeners.add(cb)
    return () => {
        listeners.delete(cb)
    }
}
