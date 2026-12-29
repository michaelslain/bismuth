// core/src/jot.ts
// Bismuth Jots: file one thought as a bullet at the end of the vault's jot note (`jot.note`), or as a
// note of its own in the jot folder (`jot.separateNotes`, `jot.folder`).
//
// The bullet is appended to the file, never written back as part of the whole note: a jot arrives
// while the note may be open and being saved elsewhere, and rewriting a copy read a moment earlier
// would drop whatever landed in between.
import { closeSync, constants, fstatSync, readSync, writeSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { atChecked, makeFolderFor, openAt } from './checkedWrite'
import { createError } from './error'
import { listMarkdown, resolveInVault } from './files'
import { jotBullet, jotNoteText, jotTitle } from './jotText'
import {
    cleanFolder,
    createNewNote,
    nameKey,
    refuseDotFolder,
    refuseHiddenFolder,
    safeFileName,
} from './newNoteFile'
import { checkOutsideWrite } from './outsideWrite'
import type { WriteMarks } from './selfWriteMarks'
import { loadAppConfig } from './settings'
import { resolveTaskFilePath } from './taskCreate'
import { agentDenyEntries, filterByPath } from './visibilityFilter'

/** The note a jot goes to when `jot.note` is empty. */
export const DEFAULT_JOT_NOTE = 'Inbox'
/** The `jot.folder` a vault that names none uses. */
const DEFAULT_JOT_FOLDER = 'Jots'

export type JotConfig = {
    note: string
    /** Save the date and time with each jot. */
    dateTime: boolean
    /** Each jot is its own note in `folder`, not a bullet in `note`. */
    separateNotes: boolean
    folder: string
}

/** The vault's `jot` settings, read from disk. */
export async function readJotConfig(vault: string): Promise<JotConfig> {
    const jot = (await loadAppConfig(vault)).jot as Partial<Record<keyof JotConfig, unknown>> | undefined
    return {
        note: typeof jot?.note === 'string' ? jot.note : DEFAULT_JOT_NOTE,
        dateTime: jot?.dateTime !== false,
        separateNotes: jot?.separateNotes === true,
        folder: typeof jot?.folder === 'string' ? jot.folder : DEFAULT_JOT_FOLDER,
    }
}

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

/** The vault-relative path of the jot note `ref` names. */
export async function resolveJotNote(root: string, ref: string): Promise<string> {
    const ids = (await listMarkdown(root)).map(rel => rel.replace(/\.md$/, ''))
    return jotNotePath(ref, ids)
}

function refuseEmpty(text: unknown): void {
    if (typeof text !== 'string' || text.trim() === '')
        throw createError('EINVAL', 'nothing to jot')
}

/**
 * Save `text` as a new note in `folder`, named after its first line, and return its path. The folder
 * is made when missing. A name already taken gets a number, so no note is ever written over; so
 * does the name of a note anywhere else in the vault, whose links would open the jot instead. With `at`
 * the note carries it as `created`. An agent is refused a folder it cannot see.
 */
export async function saveJotNote(root: string, folder: string, text: string, at?: Date, marks?: WriteMarks): Promise<string> {
    refuseEmpty(text)
    const inVault = cleanFolder(folder)
    await refuseHiddenFolder(root, inVault)
    await refuseDotFolder(await realpath(root), inVault)
    // Only notes the caller may see count: a number would tell an agent that a hidden one exists.
    const seen = filterByPath(await listMarkdown(root), await agentDenyEntries(root), rel => rel)
    const taken = new Set(seen.map(rel => nameKey(rel.slice(rel.lastIndexOf('/') + 1))))
    return createNewNote(root, inVault, safeFileName(jotTitle(text)) || 'jot', jotNoteText(text, at), taken, undefined, marks)
}

/** Append `text` as a bullet to `rel`, creating the note and its folders when missing. With `at` the
 *  bullet carries the date and time. */
export function appendJot(root: string, rel: string, text: string, at?: Date): void {
    refuseEmpty(text)
    const full = resolveInVault(root, rel)
    checkOutsideWrite(full, { ahead: true })
    makeFolderFor(full)
    atChecked(full, {}, (name, stands) => {
        const fd = openAt(name, stands, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT, 0o644)
        try {
            appendBullet(fd, text, at)
        } finally {
            closeSync(fd)
        }
    })
}

function appendBullet(fd: number, text: string, at?: Date): void {
    const { size } = fstatSync(fd)
    const last = Buffer.alloc(1)
    const midLine = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
    // A note written with CRLF line ends keeps them.
    const head = Buffer.alloc(Math.min(size, 4096))
    const crlf = readSync(fd, head, 0, head.length, 0) > 0 && head.includes('\r\n')
    const bullet = `${midLine ? '\n' : ''}${jotBullet(text, at)}`
    // One write, so the whole bullet lands together.
    const bytes = Buffer.from(crlf ? bullet.replace(/\n/g, '\r\n') : bullet)
    let done = 0
    while (done < bytes.length) done += writeSync(fd, bytes, done)
}
