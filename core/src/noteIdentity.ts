// Which file a note is, apart from its name, so a save under way when a person renames the note in Finder or
// with `mv` can follow it: such a rename is announced by nobody, and the save would bring the old name back with
// the typing in it while the renamed note went without. The server remembers the file behind each note it reads
// or saves for the editor, and a save that finds its note gone, or another file at its name, looks for that file
// under another name.
//
// What the server remembers of a name is the file read there last, which is the wrong one once another file has
// the name and anything (the save itself, another pane) has read it. So a reader is told which file its text is
// (`fileKey`, sent as `X-Bismuth-File`) and says so when it saves (`from`); that wins over what is remembered.
//
// Inode numbers are used again after a delete on some disks, so a file counts as the same one only when its
// creation date matches as well.
//
// A move made here leaves a pointer at the old name, because a view in another window may still hold the note
// under it. A file made at the name ends that, and so does a view that opens on the name while nothing is there,
// for the blank page of its own window only: what is typed there is a new note's, not the old one's.
import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'
import { mapWithConcurrency } from './concurrency'
import { isCompanionable } from './fileKinds'

type FileId = string
/** `owner`: the file an ink or companion file belongs to (`paper.pdf` for `paper.pdf.draw`). */
type Identity = {
    file?: FileId
    owner?: FileId
    /** Where a move made here took it. */
    at?: string
    /** The windows that opened a blank page on this name since the note left it. */
    blank?: Set<string>
}

/** The file a write made here put in the place of another: a note keeps its identity through our own saves, so
 *  text read before one of them still names its note. Kept at most `KEEP_WRITES`, the oldest go first. */
const rewritten = new Map<FileId, FileId>()
const KEEP_WRITES = 5000

/** Notes remembered at most; the one seen longest ago goes first. */
const KEEP = 2000
const known = new Map<string, Identity>()

const idOf = (st: { dev: number; ino: number; birthtimeMs: number }): FileId => `${st.dev}-${st.ino}-${st.birthtimeMs}`

/** Which file is at `abs`, apart from its name; null for none. */
export function fileKey(abs: string): FileId | null {
    try {
        const st = statSync(abs)
        return st.isFile() ? idOf(st) : null
    } catch {
        return null
    }
}

/** The file `id` has become through the saves made here. */
function latest(id: FileId): FileId {
    for (let hops = 0; hops < KEEP_WRITES; hops++) {
        const next = rewritten.get(id)
        if (next === undefined) break
        id = next
    }
    return id
}

const same = (a: FileId, b: FileId): boolean => latest(a) === latest(b)

function ownerOf(abs: string): string | null {
    if (abs.endsWith('.draw')) return extname(abs.slice(0, -'.draw'.length)) ? abs.slice(0, -'.draw'.length) : null
    const binary = abs.slice(0, -'.md'.length)
    return abs.endsWith('.md') && isCompanionable(binary) ? binary : null
}

/** The editor holds this note now. */
export function rememberNote(abs: string): void {
    const file = fileKey(abs)
    if (!file) return
    const owner = ownerOf(abs)
    remember(abs, { file, owner: (owner !== null && fileKey(owner)) || undefined })
}

function remember(abs: string, id: Identity): void {
    known.delete(abs)
    known.set(abs, id)
    if (known.size > KEEP) known.delete(known.keys().next().value!)
}

/** A write gives a note a new inode: keep up. `before`: the file that was there. */
export function noteWritten(abs: string, before: FileId | null): void {
    const now = fileKey(abs)
    if (before && now && before !== now) {
        rewritten.set(before, now)
        if (rewritten.size > KEEP_WRITES) rewritten.delete(rewritten.keys().next().value!)
    }
    if (known.has(abs)) rememberNote(abs)
}

/** The remembered names at or under `abs`, whatever case or accent form they are spelled in. */
function namesUnder(abs: string): string[] {
    const fold = (p: string) => p.normalize('NFC').toLowerCase()
    const at = fold(abs)
    return [...known.keys()].filter(k => fold(k) === at || fold(k).startsWith(at + sep))
}

/** Whatever was at or under `abs` is not what is there from now on. */
export function forgetNote(abs: string): void {
    for (const k of namesUnder(abs)) known.delete(k)
}

/** `from` (a file, or a folder and all in it) now lies at `to`. */
export function noteMoved(from: string, to: string): void {
    const moved = [...new Set([from, ...namesUnder(from)])].map(k => ({ k, id: known.get(k) }))
    forgetNote(to)
    for (const { k, id } of moved) {
        if (id?.at !== undefined) continue // left that name before
        const at = to + k.slice(from.length)
        rememberNote(at)
        if (at !== k) remember(k, { ...id, at, blank: undefined })
    }
}

/** `window` opened `abs` and nothing was there. */
export function openedBlank(abs: string, window: string): void {
    const id = known.get(abs)
    if (id) (id.blank ??= new Set()).add(window)
}

/** Whether what `window` saves from a blank page at `abs` is a new note. */
export function startedBlank(abs: string, window: string): boolean {
    return known.get(abs)?.blank?.has(window) ?? false
}

/** The file the moves made here took `abs` to; null when it is gone or in the trash. */
function movedHere(root: string, abs: string): string | null {
    let at = abs
    for (let hops = 0; hops < 50; hops++) {
        const next = known.get(at)?.at
        if (next === undefined) break
        at = next
    }
    const rel = relative(root, at).split(sep).join('/')
    return at === abs || rel.split('/').some(part => part.startsWith('.')) ? null : rel
}

/** Where the note remembered at `rel` lies now, vault-relative: null while it is still there, when it was
 *  never remembered, and when it left the vault or went to the trash. `holds`: the save was made from a file
 *  with something in it, not from a blank page. `from`: the file the saved text was read from, when the caller
 *  says so; the name may have been read again since, with another file at it. */
export async function renamedTo(root: string, rel: string, holds: boolean, from?: string): Promise<string | null> {
    const abs = resolve(root, rel)
    const last = known.get(abs)
    const id: Identity | undefined = from === undefined || (last?.file && same(last.file, from)) ? last : { file: from }
    if (!id) return null
    const here = fileKey(abs)
    if (here && id.file && same(here, id.file)) return null
    // a blank page at the name of another PDF's ink is drawing on the PDF that is there now
    const owner = id.owner && !holds ? fileKey(ownerOf(abs)!) : null
    if (owner && !same(owner, id.owner!)) return null
    const followMove = async (): Promise<string | null> => {
        const at = movedHere(resolve(root), abs)
        if (at === null) return null
        // renamed again since, outside the app
        return (await renamedTo(root, at, holds, from)) ?? (fileKey(resolve(root, at)) ? at : null)
    }
    if (id.at !== undefined) return followMove()
    const { file } = id
    if (!file) return null
    const { walkDir } = await import('./files') // files.ts imports this module
    // with another file at the name, a program that rewrote the note may have kept the old one as a backup
    // (`a.md~`), which is no rename
    const files = await walkDir(root, d => d.isFile() && (!here || extname(d.name) === extname(abs)))
    const now = latest(file)
    let found: string | null = null
    await mapWithConcurrency(files, 32, async f => {
        const st = found === null ? await stat(join(root, f.rel)).catch(() => null) : null
        if (st && idOf(st) === now) found = f.rel
    })
    // another program rewrote the file the caller names, and the app has moved the note since
    if (found === null && last?.at !== undefined) return followMove()
    // rewritten where it lay: remember the new file, so the next save does not search again
    if (found === null && here) rememberNote(abs)
    return found
}

/** Tests only. */
export function forgetNotes(): void {
    known.clear()
    rewritten.clear()
}
