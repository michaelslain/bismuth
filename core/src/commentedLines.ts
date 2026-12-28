// core/src/commentedLines.ts
// Which lines of the notes a repeating job (the grammar check) has already commented on, so that its
// next run does not raise a comment the person settled. `.daemon/commented-lines` holds one line per
// comment: a fingerprint of the job and the line's text, and one of the note's path. Never the text or
// the path themselves, because a note can be hidden later. A rewritten line has a new fingerprint.
// It is not under `.daemon/state`, which is closed to a job's shell in a vault that hides notes.
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { createError } from './error'
import { listMarkdown } from './files'
import { parseComments } from './noteComments'
import { mayWriteAt } from './outsideWrite'

const file = (vault: string) => join(vault, '.daemon', 'commented-lines')
const print = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)
/** `./a.md` and `a.md` are one note. */
const printPath = (path: string) => print(posix.normalize(path))

/** The lines of `md` as they read without comments, spaces folded. Line breaks inside a comment are
 *  kept, so an index here is a line of the note. */
export function plainLines(md: string): string[] {
    let plain = ''
    let at = 0
    for (const c of parseComments(md)) {
        const breaks = md.slice(c.body.from, c.body.to).replace(/[^\n]/g, '')
        plain += md.slice(at, c.from) + (c.anchor?.text ?? '') + breaks
        at = c.to
    }
    return (plain + md.slice(at)).split('\n').map(line => line.replace(/\s+/g, ' ').trim())
}

/** What to remember of `job` commenting on the 1-based `line` of the note `md`. Throws when the note
 *  has no text there, before anything is written. */
export function commentedLineEntry(job: string, path: string, md: string, line: number): string {
    const text = plainLines(md)[line - 1]
    if (!text) throw createError('EINVAL', `the note has no text on line ${line}`)
    return `${print(`${job}\n${text}`)} ${printPath(path)}\n`
}

export async function rememberCommentedLine(vault: string, entry: string): Promise<void> {
    if (!mayWriteAt(file(vault))) return
    await mkdir(join(vault, '.daemon'), { recursive: true })
    await appendFile(file(vault), entry)
}

/** The 1-based lines of the note `md` that `job` commented on before and that read the same since. A
 *  line counts for the note it was in, or for any note once that one is gone: it was moved. */
export async function commentedLines(
    vault: string,
    job: string,
    path: string,
    md: string,
): Promise<number[]> {
    const saved = (await readFile(file(vault), 'utf8').catch(() => '')).split('\n').filter(Boolean)
    if (saved.length === 0) return []
    const others = new Set((await listMarkdown(vault)).map(printPath))
    others.delete(printPath(path))
    const known = new Set(saved.map(s => s.split(' ')).filter(([, note]) => !others.has(note!)).map(([l]) => l))
    return plainLines(md).flatMap((text, i) => (text && known.has(print(`${job}\n${text}`)) ? [i + 1] : []))
}
