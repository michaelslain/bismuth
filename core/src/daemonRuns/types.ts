// core/src/daemonRuns/types.ts
// What one daemon run changed on disk, as recorded beside its log and served to the app and CLI.
// Pure types, no I/O.

/** `vault`: the vault's own files. `memory`: `<vault>/.daemon/memory`, which is its own git repo. */
export type RunArea = 'vault' | 'memory'

/** One step of a file's history during a run. Git blob ids; null = the file did not exist. */
export type FileEdit = { before: string | null; after: string | null }

export type RunFile = {
    area: RunArea
    /** Relative to the area's root, `/`-separated. */
    path: string
    /** The daemon's own edits, oldest first, adjacent ones joined. More than one only when someone
     *  else changed the file between two of them. */
    edits: FileEdit[]
}

export type RunKind = 'cron' | 'page' | 'button'

export type RunRecord = {
    v: 1
    id: string
    kind: RunKind
    name: string
    startedAt: string
    /** Absent while the run is live, or forever when the daemon died in the middle of it. */
    endedAt?: string
    /** Files the daemon changed. */
    files: RunFile[]
    /** Files that changed while it ran but not by its own tool calls: never put back. */
    others: RunFile[]
    /** Why nothing could be recorded. */
    unrecorded?: 'no-repo' | 'failed'
    /** Set by a put back, cleared by a redo. `files` are the edits the put back itself made; after
     *  a redo that had to leave some files, only theirs.
     *  `applying` is true from the moment the plan is pinned until its last file is written, so a
     *  put back that was cut short is told from a finished one and run again to the end.
     *  `partial`: a redo brought back all but these files, or an agent's put back left files the vault
     *  hides from it, so the run can be put back again.
     *  `earlier`, beside `applying`: the files (area and path) that an earlier put back had done.
     *  `redoing`: the files that a redo which has not ended set out to bring back.
     *  `left`: what the last put back or redo left as it was, with why. */
    undone?: {
        at: string
        files: RunFile[]
        applying?: boolean
        partial?: boolean
        /** Beside `partial`, when an agent's put back left files the vault hides: the files (area and path) that are
         *  back. They stay as they are when the rest is put back. */
        back?: string[]
        earlier?: string[]
        redoing?: string[]
        left?: { path: string; reason: LeftReason }[]
    }
}

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string }
export type DiffHunk = { oldStart: number; newStart: number; lines: DiffLine[] }

/** One changed file as the log shows it. */
export type RunFileView = {
    area: RunArea
    /** Vault-relative (a memory file reads `.daemon/memory/<path>`). */
    path: string
    change: 'added' | 'edited' | 'deleted'
    added: number
    removed: number
    /** Empty for a binary file. */
    hunks: DiffHunk[]
    binary?: boolean
    /** The diff was cut at the line cap. */
    truncated?: boolean
}

export type RunView = {
    id: string
    kind: RunKind
    name: string
    startedAt: string
    endedAt?: string
    files: RunFileView[]
    others: RunFileView[]
    unrecorded?: 'no-repo' | 'failed'
    undoneAt?: string
    /** What the last put back or redo left as it was, with why. */
    left?: UndoResult['left']
    /** A redo brought back everything but the left files: the run can be put back again. */
    partial?: boolean
}

/** `conflict`: edited since in the same lines. `edited`: created by the run and edited since.
 *  `moved`: the run moved it, and it was moved again or deleted since.
 *  `exists`: deleted by the run and something else is there now. `unreadable`: it could not be
 *  read or written. A left file is untouched on disk. */
export type LeftReason = 'conflict' | 'edited' | 'moved' | 'exists' | 'unreadable'

export type UndoResult = {
    /** Vault-relative paths changed on disk. */
    changed: string[]
    /** Already as they were; nothing to do. */
    already: string[]
    left: { path: string; reason: LeftReason }[]
    /** How many files an agent's call left as they are because the vault hides them or their text.
     *  They are in none of the lists above. */
    withheld?: number
}
