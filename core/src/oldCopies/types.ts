// What the app and the CLI are told of a hidden note's old copies.

/** Where old copies are: the vault's snapshots, what the doctor saved before a repair, the log of errors. */
export type CopyPlace = 'history' | 'repairs' | 'errors'

export type PlaceCopies = {
    place: CopyPlace
    /** Versions of a note, or lines of the error log. */
    copies: number
    /** How many notes they are of. */
    notes: number
    /** When the first and the last of them were made. Absent where nothing says. */
    from?: string
    to?: string
    /** Why a delete leaves them. Absent when it takes them. */
    stays?: string
}

export type OldCopies = {
    /** The notes, or the one folder, by their paths in the vault. */
    paths: string[]
    folder: boolean
    /** How many a delete takes. */
    total: number
    places: PlaceCopies[]
}

/** Whether a path of the vault, as it is or was named, is one of the notes that is asked about. */
export type IsTarget = (path: string) => boolean
