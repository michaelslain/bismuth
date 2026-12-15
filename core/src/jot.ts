// core/src/jot.ts
// Quick jot: file one thought as a bullet at the end of the vault's jot note (`jot.note`).
//
// The bullet is appended to the file, never written back as part of the whole note: a jot arrives
// while the note may be open and being saved elsewhere, and rewriting a copy read a moment earlier
// would drop whatever landed in between.
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { createError } from './error'
import { listMarkdown, resolveInVault } from './files'
import { resolveTaskFilePath } from './taskCreate'

/** The note a jot goes to when `jot.note` is empty. */
export const DEFAULT_JOT_NOTE = 'Inbox'

/**
 * A `jot.note` ref (`Inbox`, `[[Inbox]]`, `notes/Inbox.md`) as the vault-relative path it names.
 * Resolves like a task note ref; when nothing matches exactly, a note whose name differs only in
 * case wins over creating a second one (`Inbox` finds `inbox.md`).
 */
export function jotNotePath(ref: string, noteIds: Iterable<string>): string {
    const wanted = ref.trim() === '' ? DEFAULT_JOT_NOTE : ref
    const ids = [...noteIds]
    const path = resolveTaskFilePath(wanted, ids)
    const id = path.slice(0, -'.md'.length)
    if (ids.includes(id)) return path
    const lower = id.toLowerCase()
    const byCase = new Map(ids.map(i => [i.toLowerCase(), i]))
    const found = resolveTaskFilePath(lower, byCase.keys()).slice(0, -'.md'.length)
    return `${byCase.get(found) ?? id}.md`
}

/** The bullet for `text`: later lines are indented under it, so a thought stays one list item. */
export function jotBullet(text: string): string {
    const lines = text.trim().split(/\r?\n/)
    return `- ${lines.map((l, i) => (i === 0 || l.trim() === '' ? l.trimEnd() : `  ${l}`)).join('\n')}\n`
}

/** The vault-relative path of the jot note `ref` names. */
export async function resolveJotNote(root: string, ref: string): Promise<string> {
    const ids = (await listMarkdown(root)).map(rel => rel.replace(/\.md$/, ''))
    return jotNotePath(ref, ids)
}

/** Append `text` as a bullet to `rel`, creating the note and its folders when missing. */
export function appendJot(root: string, rel: string, text: string): void {
    if (typeof text !== 'string' || text.trim() === '')
        throw createError('EINVAL', 'nothing to jot')
    const full = resolveInVault(root, rel)
    mkdirSync(dirname(full), { recursive: true })
    const fd = openSync(full, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT, 0o644)
    try {
        const { size } = fstatSync(fd)
        const last = Buffer.alloc(1)
        const midLine = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
        // A note written with CRLF line ends keeps them.
        const head = Buffer.alloc(Math.min(size, 4096))
        const crlf = readSync(fd, head, 0, head.length, 0) > 0 && head.includes('\r\n')
        const bullet = `${midLine ? '\n' : ''}${jotBullet(text)}`
        // One write, so the whole bullet lands together.
        const bytes = Buffer.from(crlf ? bullet.replace(/\n/g, '\r\n') : bullet)
        let done = 0
        while (done < bytes.length) done += writeSync(fd, bytes, done)
    } finally {
        closeSync(fd)
    }
}
