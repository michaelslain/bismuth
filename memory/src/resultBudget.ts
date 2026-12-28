// memory/src/resultBudget.ts
// Bound what an agent-facing search returns. A broad `recall` (one common word across a 135-note
// graph) returned every matching note whole, ~95k characters, which overflows a tool result and
// sends the agent to read it back from a file. Instead: rank the matches, return the best ones
// whole until the character budget is spent, and list the rest as one-line pointers the agent can
// open by path. `bismuth history` applies the same budget to its sessions.
import { noteDescription, type MemoryNote } from './graph'
import { buildRecallIndex, rankNotes } from './rank'

/** Characters of full results an agent-facing search returns before the rest become pointers. */
export const RESULT_BUDGET_CHARS = 9000

/** Characters of pointers (name + type + description + path) listed after the whole notes. A
 *  broad any-word match once pointed at 457 notes, 133k characters, past any tool result. */
export const POINTER_BUDGET_CHARS = 6000

/** Most pointers listed after the whole notes, whatever their size. */
export const MAX_POINTERS = 40

export interface NotePointer {
    name: string
    type: string
    description: string
}

const noteSize = (n: MemoryNote) =>
    n.content.length + n.name.length + JSON.stringify(n.frontmatter).length

/** Characters of `text` in the JSON the caller returns: each backslash of a Windows path takes two there. */
const writtenLength = (text: string) => JSON.stringify(text).length - 2

/** Best match first: notes the ranker scores for the query's keywords, by score, then the rest
 *  (a filter-only query such as `type:person`) by most recently updated. */
export function orderMatches(notes: MemoryNote[], keywords: string[]): MemoryNote[] {
    const byUpdated = [...notes].sort((a, b) =>
        b.frontmatter.updated.localeCompare(a.frontmatter.updated),
    )
    if (!keywords.length || notes.length < 2) return byUpdated
    const ranked = rankNotes(buildRecallIndex(notes), { primary: keywords.join(' ') }, {
        limit: notes.length,
    })
    const first = ranked.map(r => r.note)
    const seen = new Set(first.map(n => n.name))
    return [...first, ...byUpdated.filter(n => !seen.has(n.name))]
}

/** Split ordered notes into the ones returned whole, pointers to the next ones, and a count of
 *  the rest. The first note is always returned whole, its content cut at the budget when it alone
 *  exceeds it. Pointers stop at `POINTER_BUDGET_CHARS` (counting the path `pathOf` gives, as the
 *  caller returns it) or `MAX_POINTERS`, whichever comes first; `omitted` counts what is left. */
export function budgetNotes(
    ordered: MemoryNote[],
    budget = RESULT_BUDGET_CHARS,
    opts: { pathOf?: (name: string) => string; pointerBudget?: number; maxPointers?: number } = {},
): { notes: MemoryNote[]; more: NotePointer[]; omitted: number } {
    const pointerBudget = opts.pointerBudget ?? POINTER_BUDGET_CHARS
    const maxPointers = opts.maxPointers ?? MAX_POINTERS
    const notes: MemoryNote[] = []
    const more: NotePointer[] = []
    let used = 0
    let pointerChars = 0
    let omitted = 0
    for (const n of ordered) {
        const size = noteSize(n)
        if (!notes.length) {
            notes.push(
                size > budget
                    ? { ...n, content: n.content.slice(0, budget) + '\n\n[… cut at the result budget]' }
                    : n,
            )
            used = Math.min(size, budget)
        } else if (!more.length && used + size <= budget) {
            notes.push(n)
            used += size
        } else if (omitted) {
            omitted++
        } else {
            const p: NotePointer = {
                name: n.name,
                type: n.frontmatter.type,
                description: noteDescription(n).slice(0, 160),
            }
            const size =
                p.name.length + p.type.length + p.description.length + writtenLength(opts.pathOf?.(p.name) ?? '')
            if (more.length >= maxPointers || pointerChars + size > pointerBudget) omitted++
            else {
                more.push(p)
                pointerChars += size
            }
        }
    }
    return { notes, more, omitted }
}
