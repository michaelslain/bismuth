// core/src/aiLines/othersText.ts: telling the text an ai wrote from text of other people that it only brought in.

/** Commands that put files in place as someone wrote them elsewhere: git taking other commits, a sync, an unpacked archive. */
const BRINGS =
    /\bgit\b[^\n;&|]*\s(pull|merge|checkout|switch|restore|stash|reset|rebase|clone|am|apply|cherry-pick|revert)\b|\b(rsync|rclone|unzip|scp|unison|curl|wget)\b|\btar\b[^\n;&|]*\s-?[a-z]*x/

export const bringsOthersText = (command: unknown): boolean => {
    const text = Array.isArray(command) ? command.join(' ') : command
    return typeof text === 'string' && BRINGS.test(text)
}

/** The longest lines of `text`, the start of a very long one: a note that `text` is a copy of holds one of them. */
export const tellingLines = (text: string): string[] =>
    [...new Set(text.split(/\r?\n/).map(l => l.trim().slice(0, 500)))]
        .filter(l => l !== '')
        .sort((a, b) => b.length - a.length)
        .slice(0, 5)

type Note = { path: string; text: string }

/** The note among `notes` that `text` is a copy of, changed or not: it holds at least half of the note's lines, and more of
 *  them than of any other's. Between equals, one that is gone (it was moved), then one of the same file name. */
export function copyOf(path: string, text: string, notes: Iterable<Note>, isGone: (path: string) => boolean): Note | undefined {
    const said = (t: string) => t.split(/\r?\n/).filter(l => l.trim() !== '')
    const name = (p: string) => p.split('/').pop()
    const here = new Set(said(text))
    let best: { note: Note; rank: number[] } | undefined
    for (const note of notes) {
        const all = said(note.text)
        const same = all.filter(l => here.has(l)).length
        if (same === 0 || same * 2 < all.length) continue
        const rank = [same, same - all.length, Number(isGone(note.path)), Number(name(note.path) === name(path))]
        const at = best ? rank.findIndex((r, k) => r !== best!.rank[k]) : 0
        if (at !== -1 && (!best || rank[at]! > best.rank[at]!)) best = { note, rank }
    }
    return best?.note
}

/** The text `was` of a note as the renames `moves` leave its links, in the lines that `now` holds that way: those are nobody's
 *  writing. */
export function linksMoved(was: string, now: string, moves: readonly { from: string; to: string }[]): string {
    if (moves.length === 0) return was
    const bare = (path: string) => path.replace(/\.md$/i, '')
    const name = (path: string) => bare(path).split('/').pop()!
    const to = new Map(moves.flatMap(m => [[bare(m.from).toLowerCase(), bare(m.to)] as const, [name(m.from).toLowerCase(), name(m.to)] as const]))
    const here = new Set(now.split('\n'))
    const moved = (line: string) =>
        line.replace(/\[\[([^\]|#]+)(?=[\]|#])/g, (all, target: string) => {
            const is = to.get(bare(target.trim()).toLowerCase())
            return is === undefined ? all : `[[${is}${/\.md$/i.test(target.trim()) ? '.md' : ''}`
        })
    return was
        .split('\n')
        .map(line => {
            const next = here.has(line) ? line : moved(line)
            return here.has(next) ? next : line
        })
        .join('\n')
}
