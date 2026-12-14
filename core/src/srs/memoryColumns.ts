// The row columns that hold what FSRS knows about a card, named after the row's own due column so a
// renamed or reverse (`dueBack`) schedule gets its own set. Pure and framework-free: the review
// writer, the importer and the app's "reset progress" all read it.

export type MemoryColumns = {
    stability: string
    difficulty: string
    /** The card's past reviews (reviewLog.ts). Only an imported card has one. */
    reviews: string
}

export function memoryColumns(due: string): MemoryColumns {
    return {
        stability: `${due}Stability`,
        difficulty: `${due}Difficulty`,
        reviews: `${due}Reviews`,
    }
}
