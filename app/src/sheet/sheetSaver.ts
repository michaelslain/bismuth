// app/src/sheet/sheetSaver.ts
//
// When a sheet's edits reach the disk: a while after the last one, or at once when somebody asks. One write
// at a time, and an edit stays unsaved until its write has landed, so one that fails is sent again by the next
// edit or flush. Plain TypeScript over an injected `SheetIO`; SheetView.tsx supplies the workbook and `api`.

export type SheetIO = {
    /** The workbook as the text of its file, now. */
    text: () => string
    write: (text: string) => Promise<void>
    /** A write landed. */
    saved: () => void
    /** A write nobody waits for failed. */
    failed: (error: unknown) => void
    /** How long after the last edit it is saved, in ms. */
    delay: number
}

export type SheetSaver = {
    /** The person, or the workbook itself, changed something. */
    changed: () => void
    /** Save what is not on disk yet, and what is changed meanwhile. Rejects when it cannot be saved. */
    flush: () => Promise<void>
    /** Whether an edit is not known to be on disk. */
    unsaved: () => boolean
    /** The text on disk as the workbook writes it: what an unchanged workbook compares equal to. */
    written: () => string | null
    /** The workbook holds what the file does, and would write it as `text`. */
    baseline: (text: string) => void
    /** Forget what is unsaved: its file is gone. */
    drop: () => void
}

export function createSheetSaver(io: SheetIO): SheetSaver {
    let timer: ReturnType<typeof setTimeout> | undefined
    let dirty = false
    let onDisk: string | null = null
    let running: Promise<void> | undefined

    const saveAll = async (): Promise<void> => {
        while (dirty) {
            dirty = false
            const text = io.text()
            // no real change: a selection, or the commands a workbook runs as it opens
            if (text === onDisk) return
            onDisk = text // before the write, whose echo may come before its answer
            try {
                await io.write(text)
            } catch (e) {
                dirty = true
                onDisk = null // it may have landed with only its answer lost
                throw e
            }
            io.saved()
        }
    }
    const flush = async (): Promise<void> => {
        clearTimeout(timer)
        // one that is under way takes along what was changed since; when it fails, this is the next try
        while (running) await running.catch(() => {})
        if (!dirty) return
        running = saveAll().finally(() => (running = undefined))
        return running
    }

    return {
        changed: () => {
            dirty = true
            clearTimeout(timer)
            timer = setTimeout(() => void flush().catch(io.failed), io.delay)
        },
        flush,
        unsaved: () => dirty || running !== undefined,
        written: () => onDisk,
        baseline: text => {
            onDisk = text
            dirty = false
            clearTimeout(timer)
        },
        drop: () => {
            dirty = false
            clearTimeout(timer)
        },
    }
}
