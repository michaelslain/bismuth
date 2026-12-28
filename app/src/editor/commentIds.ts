// app/src/editor/commentIds.ts
// Which comment is which after the note changed. Each comment has an id that lasts as long as the
// comment does, so its card, its open state and what is typed in it stay with it whatever is added,
// removed or reworded around it, or in it.
import type { CommentEntry, NoteComment } from '../../../core/src/noteComments'

let last = 0
export const newId = (): string => `c${++last}`

/** The ids of `now`, given the comments before the change and theirs. `moved` says where a position
 *  went, keeping to the text after it (1) or before it (-1), or null when that text was replaced. A comment
 *  is known by what it says; and when it says something else, by both its ends standing where they did, or
 *  by its words or its text being the same between the same neighbours. A place alone says nothing: a
 *  comment written right before another starts where that one did. */
export function carryIds(
    ids: readonly string[],
    was: readonly NoteComment[],
    now: readonly NoteComment[],
    moved: (pos: number, side: 1 | -1) => number | null,
): string[] {
    const out: (string | undefined)[] = now.map(() => undefined)
    const from: number[] = now.map(() => -1)
    const left = new Set(was.keys())
    const take = (i: number, j: number) => {
        out[j] = ids[i]
        from[j] = i
        left.delete(i)
    }
    const words = (c: NoteComment) => c.anchor?.text ?? ''
    const text = (c: NoteComment) => c.entries[0]?.text ?? ''
    const same = (a: NoteComment, b: NoteComment) => words(a) === words(b) && text(a) === text(b)

    const at = new Map(now.map((c, j) => [c.from, j]))
    const start = was.map(c => at.get(moved(c.from, 1) ?? -1))
    was.forEach((c, i) => {
        const j = start[i]
        if (j !== undefined && out[j] === undefined && same(c, now[j])) take(i, j)
    })
    for (const i of [...left]) {
        const j = now.findIndex((c, k) => out[k] === undefined && same(was[i], c))
        if (j !== -1) take(i, j)
    }
    for (const i of [...left]) {
        const j = start[i]
        if (j !== undefined && out[j] === undefined && moved(was[i].to, -1) === now[j].to) take(i, j)
    }
    for (let j = 0; left.size && j < now.length; j++) {
        if (out[j] !== undefined) continue
        const before = j ? from[j - 1] : -1
        const next = from.findIndex((i, k) => k > j && i !== -1)
        const after = next === -1 ? was.length : from[next]
        const alike = [...left].filter(
            i =>
                i > before &&
                i < after &&
                ((words(was[i]) && words(was[i]) === words(now[j])) || (text(was[i]) && text(was[i]) === text(now[j]))),
        )
        if (alike.length === 1) take(alike[0], j)
    }
    return out.map(id => id ?? newId())
}

const sameEntries = (a: readonly CommentEntry[], b: readonly CommentEntry[]): boolean =>
    a.length === b.length && a.every((e, i) => e.author === b[i].author && e.text === b[i].text)

/** `now` with the entries of `was` wherever a comment still says the same. A card draws its words anew when it
 *  is handed other entries, each in an editor of its own, so what an edit left alone keeps the ones it had. */
export function keepEntries(was: readonly NoteComment[], now: readonly NoteComment[]): NoteComment[] {
    // counted from the end too, for the comments after one that came or went
    const shift = was.length - now.length
    return now.map((c, i) => {
        const old = [was[i], was[i + shift]].find(o => o && sameEntries(o.entries, c.entries))
        return old ? { ...c, entries: old.entries } : c
    })
}
