// Which note each version in a vault's history is of. One path can be of several notes in turn (`Untitled.md`), and one note
// can have had several, so each file is followed from the newest commit back: a line ends at the name a file has now, or had
// when it was deleted, and goes back through renames. Where a line may go on or may be another note, it goes on in doubt.
import { FRONTMATTER_REGEX } from '../frontmatter'

/** `status` as git has it, with how alike the two are. `was` is the other name of a rename. */
export type Change = { from: string; to: string; status: string; isFile: boolean; path: string; was?: string }
export type Commit = { sha: string; at: number; parents: string[]; changes: Change[] }

/** What has to hold for the older of two texts to be the same note's. `others` are the files that came or changed in the
 *  same commit: none of them may be as near to it. With `isRename` the words have to be the same. */
type Doubt = { was: string; is: string; others: string[]; isRename: boolean }

/** Whether the older text is the same note's, by the texts of the blobs. What is not proven is not. */
export function isSettled({ was, is, others, isRename }: Doubt, texts: Map<string, string>): boolean {
    const [a, b] = [texts.get(was), texts.get(is)]
    if (a === undefined || b === undefined || (isRename && !isSameText(a, b))) return false
    if (!isSameText(a, b) && shareOf(withoutHeadings(a), withoutHeadings(b)) <= KEPT) return false
    // a heading tells two notes of one template apart
    const share = shareOf(a, b)
    return share > 0 && others.every(o => texts.has(o) && shareOf(a, texts.get(o)!) < share)
}

export type Line = {
    /** The name the file has now, or the last it had. */
    end: string
    isAlive: boolean
    /** The newer part this one is before. */
    later?: Line
    /** Why this may be another note than `later`. */
    doubt?: Doubt | 'unsure'
}

export type Version = { blob: string; path: string; at: number; line: Line; commit?: string }

/** Whether each commit has one before it and one after it, but for the first and the last. */
export function isLinear(all: Commit[]): boolean {
    const before = all.flatMap(c => c.parents)
    return all.every(c => c.parents.length <= 1) && new Set(before).size === before.length && all.length - before.length === 1
}

/** With more other files than this in one commit it is not asked which of them a text went to. */
const MOST_OTHERS = 2_000

export function followLines(all: Commit[], linear: boolean): { versions: Version[]; lines: Line[] } {
    const versions: Version[] = []
    const lines: Line[] = []
    const line = (l: Line) => (lines.push(l), l)
    const at = new Map<string, Line>()
    /** The lines that begin at a name, for a file that was there before. */
    const begun = new Map<string, { line: Line; doubt: (was: string) => Line['doubt'] }>()
    /** The files that came in any snapshot so far. */
    const came: Change[] = []
    /** The names that some line had. */
    const seen = new Set<string>()
    const before = (later: Line, doubt: Line['doubt']): Line => line({ end: later.end, isAlive: later.isAlive, later, doubt })
    for (const c of all) {
        const next = new Map<string, Line>()
        const moved = new Set(c.changes.flatMap(e => e.was ?? []))
        const others = (e: Change, among: Change[]) => among.filter(o => o !== e && o.isFile && !o.status.startsWith('D') && kindOf(o.path) === kindOf(e.path)).map(o => o.to)
        const from = came.length
        came.push(...c.changes.filter(e => /^[ARC]/.test(e.status)))
        const doubt = (e: Change, was: string, isRename: boolean, among = c.changes): Line['doubt'] => {
            const all = others(e, among)
            return all.length > MOST_OTHERS ? 'unsure' : { was, is: e.to, others: all, isRename }
        }
        const wentAlike = (blob: string) => c.changes.filter(e => /^[DR]/.test(e.status) && e.from === blob).length
        for (const e of c.changes) {
            if (e.status.startsWith('D')) {
                if (moved.has(e.path)) continue
                const later = begun.get(e.path)
                begun.delete(e.path)
                next.set(e.path, later ? before(later.line, later.doubt(e.from)) : line({ end: e.path, isAlive: false }))
                continue
            }
            let own = at.get(e.path)
            // of a name that another file took, this is one that is gone
            if (!own) at.set(e.path, (own = line({ end: e.path, isAlive: !seen.has(e.path) })))
            seen.add(e.path)
            if (e.isFile) versions.push({ blob: e.to, path: e.path, at: c.at, line: own, commit: c.sha })
            if (e.was !== undefined && !next.has(e.was)) {
                at.delete(e.path)
                // of two files alike that went at once, none can be told to have become this one
                next.set(e.was, before(own, wentAlike(e.from) > 1 ? 'unsure' : doubt(e, e.from, true)))
            } else if (/^[ARC]/.test(e.status)) {
                at.delete(e.path)
                // asked where the name was left: any file that came since then may be the one that left it
                begun.set(e.path, { line: own, doubt: was => doubt(e, was, true, [...c.changes, ...came.slice(from)]) })
            } else if (moved.has(e.path)) at.delete(e.path)
            else next.set(e.path, before(own, doubt(e, e.from, false)))
        }
        for (const [path, l] of next) {
            at.set(path, l)
            seen.add(path)
            // a name that went to another file is no longer the start of the one that had it
            if (moved.has(path)) begun.delete(path)
        }
        if (!linear) {
            at.clear()
            begun.clear()
        }
    }
    return { versions, lines }
}

const bodyOf = (text: string) => text.replace(FRONTMATTER_REGEX, '').trim()

const kindOf = (path: string) => /\.[^./]*$/.exec(path)?.[0] ?? ''

/** Whether two texts are one note's, what is said of it above the text aside. Two that are empty tell nothing. */
export const isSameText = (a: string, b: string): boolean => bodyOf(a) !== '' && bodyOf(a) === bodyOf(b)

/** More than this much of the older text is kept from one version of a note to the next. */
const KEPT = 0.5
const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean)

/** Notes of one template have the headings in common, so those do not tell that a text was kept. */
const withoutHeadings = (text: string) => bodyOf(text).replace(/^#{1,6}\s.*$/gm, '')

/** The pairs of words that follow each other. */
const pairsOf = (text: string) => {
    const words = wordsOf(text)
    return words.length === 1 ? words : words.slice(1).map((w, i) => `${words[i]} ${w}`)
}

/** How much of the older text is in the newer one. */
function shareOf(was: string, is: string): number {
    const had = pairsOf(bodyOf(was))
    const left = new Map<string, number>()
    for (const w of pairsOf(bodyOf(is))) left.set(w, (left.get(w) ?? 0) + 1)
    let kept = 0
    for (const w of had) {
        const n = left.get(w) ?? 0
        if (n > 0) kept++
        left.set(w, n - 1)
    }
    return had.length === 0 ? 0 : kept / had.length
}
