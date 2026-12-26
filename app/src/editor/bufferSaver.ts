// app/src/editor/bufferSaver.ts
//
// The save path of one note buffer: read disk, three-way-merge the buffer into it, write with a
// concurrency check, retry when disk moved again. Plain TypeScript over an injected `SaveIO`, so a
// test drives it with an in-memory disk; Editor.tsx supplies `api` and the view-dependent parts
// (`nextBase`, `onMerged`).
//
// A save outlives the buffer that asked for it: a note switch starts the old note's save and then
// resets the editor for the new note while that save is still reading disk. Each save therefore
// carries what it needs from the moment it was asked for, never from the editor's live state:
//   - its merge anchor (`base`), captured when `save` is called. Read after the await instead, it
//     is already the NEW buffer's (unset), and a text merged against "disk is the base" overwrites
//     every line that landed in the file since the buffer was loaded.
//   - its buffer generation. Once the editor has moved to another buffer, a finishing save writes
//     its own path and leaves the new buffer's anchor and bookkeeping alone.
// Saves of one buffer run one after another, so the second reads the disk the first wrote.
//
// A save also outlives its note's path: the note can move while it runs. The move waits for a write
// already under way and then takes the file away (core's moveEntrySynced holds the note), so a save
// that finds its file gone where a move is known writes to where the note went, never back to the
// old path, which would bring it back with the typing and leave the moved note without it. A rename
// made outside the app is announced by nobody: the refused write names the new path, and `onRenamed`
// tells the app before the save follows it. Another file may have the old name by then, and reading it
// tells nothing, so the anchor carries which file it was read from (`setBase`) and the write names it.
//
// A save never brings back a note deleted in the app. An absent file reads as empty, so a save that
// finds nothing at the path it is about to write, has no move to follow and hears `deleted` writes
// nothing and answers `dropped`. It asks again after every refused write, since a delete can land
// between the read and the write. Text at the path (a delete that failed or was undone) is saved to
// as usual, and an absent file nobody deleted in the app is written with the typing in it.

import { trackWrite } from '../writesUnderWay'
import { threeWayMerge } from './saveReconcile'

export type CheckedWrite =
    /** `file`: which file the note is now, apart from its name (fileOrigin.ts). */
    | { conflict: false; file?: string }
    /** `movedTo`: the note was renamed outside the app and lives there now. `file`: the one `current` is. */
    | { conflict: true; current: string; movedTo?: string; file?: string }

export interface SaveIO {
    read(path: string): Promise<string>
    write(path: string, contents: string): Promise<void>
    writeChecked(
        path: string,
        contents: string,
        baseText: string,
        /** The file the merge anchor was read from. */
        from?: string,
    ): Promise<CheckedWrite>
}

export interface SaveOutcome {
    /** Where the text landed: the path asked for, or where the note moved while the save ran. */
    path: string
    /** The text that reached disk: the buffer plus whatever the merge took from the file. */
    finalText: string
    /** An external edit overlapped the buffer's own; the buffer's text was kept. */
    conflicted: boolean
    /** False when the editor moved to another buffer while this save ran. */
    live: boolean
    /** Nothing was written, since the note was deleted in the app. `finalText` is the buffer's own. */
    dropped: boolean
}

export interface SaveHooks {
    /** Called with each merged text right before it is written, only while the buffer is current. */
    onMerged?: (text: string) => void
    /** The merge anchor after the write, only while the buffer is current. Defaults to what was written. */
    nextBase?: (saved: string, written: string) => string
    /** Where the note at a path is now, after any move made while this save ran (moveTrail.ts). */
    where?: (path: string) => string
    /** The note turned out to be renamed outside the app. `where` answers with the new path afterwards. */
    onRenamed?: (from: string, to: string) => void
    /** Whether the file this buffer came from has been deleted in the app since the buffer opened. */
    deleted?: () => boolean
}

/** A writer racing the read-to-write gap this many times in a row is written over, so the person's
 *  edit is never dropped forever. */
const MAX_MERGE_ATTEMPTS = 5

export function createBufferSaver(io: SaveIO) {
    let generation = 0
    let base: string | undefined
    let baseFile: string | undefined
    let chain: Promise<unknown> = Promise.resolve()

    async function run(
        path: string,
        text: string,
        baseAtCall: string | undefined,
        fileAtCall: string | undefined,
        gen: number,
        hooks: SaveHooks,
    ): Promise<SaveOutcome> {
        // The buffer still current: its anchor may have moved since the call (an earlier save of
        // it finished). Another buffer now: the anchor from the call is the only right one.
        const anchor = gen === generation ? base : baseAtCall
        let file = gen === generation ? baseFile : fileAtCall
        let target = path
        let disk = ''
        // False when the read failed and `disk` is a stand-in, which says nothing about the file.
        let diskKnown = true
        const load = async (): Promise<void> => {
            try {
                disk = await io.read(target)
                diskKnown = true
            } catch {
                disk = anchor ?? text // the read failed (rare): the unchecked-write base
                diskKnown = false
            }
        }
        await load()
        // The file is gone (an absent note reads as empty) while the buffer came from a note that had
        // text, and a move took the note elsewhere: write there instead. `where` is asked from the
        // path the save was asked for, so it follows every move so far, in order, each time.
        const movedTo = (): string | null => {
            if (disk !== '' || !anchor || !hooks.where) return null
            const now = hooks.where(path)
            return now === target ? null : now
        }
        const follow = async (to: string): Promise<void> => {
            target = to
            conflicted = false // that was a merge against a file that is not the note
            await load()
        }
        let conflicted = false
        const first = movedTo()
        if (first !== null) await follow(first)
        let finalText = text
        let dropped = false
        for (let attempt = 0; ; attempt++) {
            // asked before every write: any move has been followed, so nothing here is the note
            if (diskKnown && disk === '' && hooks.deleted?.()) {
                dropped = true
                finalText = text
                conflicted = false
                break
            }
            const merge = threeWayMerge(anchor ?? disk, text, disk)
            finalText = merge.text
            if (merge.conflict) conflicted = true
            if (gen === generation) hooks.onMerged?.(finalText)
            if (attempt >= MAX_MERGE_ATTEMPTS) {
                await io.write(target, finalText)
                file = undefined
                break
            }
            const res = await io.writeChecked(target, finalText, disk, file)
            if (!res.conflict) {
                file = res.file
                break
            }
            disk = res.current // disk moved again between the read and the write: retry against it
            diskKnown = true
            if (res.movedTo !== undefined) hooks.onRenamed?.(target, res.movedTo)
            // not renamed: the note was rewritten where it lies, and is this file now
            else file = res.file
            const to = res.movedTo ?? movedTo()
            if (to !== null) await follow(to)
        }
        const live = gen === generation
        if (live && !dropped) {
            base = hooks.nextBase ? hooks.nextBase(text, finalText) : finalText
            baseFile = file
        }
        return { path: target, finalText, conflicted, live, dropped }
    }

    return {
        /** The editor now shows a different buffer (or none): the next anchor is set when it loads. */
        switchBuffer(): void {
            generation++
            base = undefined
            baseFile = undefined
            chain = Promise.resolve()
        },
        /** Resolves once every save asked for so far is over, landed or not. */
        idle: (): Promise<unknown> => chain,
        base: (): string | undefined => base,
        baseFile: (): string | undefined => baseFile,
        /** `file`: which file `text` was read from. */
        setBase(text: string | undefined, file?: string): void {
            base = text
            baseFile = file
        },
        /** Merge `text` into the file at `path` and write it. Never rejects the saves queued behind it. */
        save(path: string, text: string, hooks: SaveHooks = {}): Promise<SaveOutcome> {
            const baseAtCall = base
            const fileAtCall = baseFile
            const gen = generation
            const result = trackWrite(chain.then(() => run(path, text, baseAtCall, fileAtCall, gen, hooks)))
            chain = result.catch(() => {})
            return result
        },
    }
}
