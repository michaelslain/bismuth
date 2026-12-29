// core/src/newNoteFile.ts
// Makes a new note under a name taken from its text, in a folder the person picked in `.settings`:
// a saved web page, a jot that is its own note. Never overwrites a file, and never writes where the
// calling agent cannot see. A folder may be a link to one the person keeps outside the vault.
import { closeSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, posix, resolve, sep } from 'node:path'
import { createFileAtomic } from './atomicWrite'
import { makeFolderFor } from './checkedWrite'
import { AppError } from './error'
import { isCompanionable } from './fileKinds'
import { standAt } from './heldFolder'
import { holdNote } from './noteWriteLock'
import { checkOutsideWrite, worksForAgent } from './outsideWrite'
import { realpathLoose } from './realPath'
import { agentChannel, agentDenyEntries, folderRestricted, isDeniedPath } from './visibilityFilter'

const MAX_NAME_CHARS = 120
// Leaves room for ` 99.md` under the 255-byte file name limit of most filesystems.
const MAX_NAME_BYTES = 230
const FORBIDDEN_IN_NAME = /[/\\:*?"<>|#^[\]\u0000-\u001f\u007f-\u009f]/g
const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
// Files a coding agent loads as instructions when it works in the folder that holds one.
const AGENT_FILES = /^(claude|claude\.local|agents|agents\.override|gemini)$/i
const NOT_VISIBLE = 'refused: that path is not visible to this agent'

/** A vault-relative folder in canonical form (`''` is the vault root). Throws when it leaves the
 *  vault or names a dot-folder, however it is spelled. */
export function cleanFolder(raw: string): string {
    const bad = () =>
        new AppError(
            'NOTE_BAD_FOLDER',
            `the folder "${raw}" must be inside the vault and not start with a dot. choose a folder such as Ideas`,
            400,
        )
    if (raw.includes('\u0000')) throw bad()
    const slashed = raw.replace(/\\/g, '/')
    if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) throw bad()
    const norm = posix.normalize(slashed || '.')
    const parts = norm.split('/').filter(p => p !== '' && p !== '.')
    if (parts.some(p => p === '..' || p.startsWith('.'))) throw bad()
    return parts.join('/')
}

export async function refuseHiddenFolder(vault: string, folder: string) {
    const channel = agentChannel()
    if (!channel) return
    const entries = await agentDenyEntries(vault)
    const hidden =
        isDeniedPath(entries, `${folder}/x.md`.replace(/^\//, '')) ||
        (await folderRestricted(vault, channel))(folder)
    if (hidden) throw new AppError('NOTE_NOT_VISIBLE', NOT_VISIBLE, 403)
}

/** A check that `folder` still leads where it does now: work that takes a while, such as a download, must not end in
 *  a folder that became a link meanwhile. */
export function folderStays(root: string, folder: string): () => void {
    const before = realpathLoose(resolve(root, folder))
    return () => {
        if (realpathLoose(resolve(root, folder)) !== before) throw ledElsewhere(folder)
    }
}

const ledElsewhere = (folder: string) =>
    new AppError('NOTE_BAD_FOLDER', `the folder "${folder}" leads somewhere else than it did. try again`, 409)

/** Refuses a folder whose deepest existing part is a symlink (or sits under one) that resolves into a
 *  dot-folder of the vault. */
export async function refuseDotFolder(root: string, folder: string) {
    let probe = folder
    while (probe) {
        const abs = resolve(root, probe)
        try {
            await lstat(abs)
        } catch {
            probe = posix.dirname(probe) === '.' ? '' : posix.dirname(probe)
            continue
        }
        return refuseDotPlace(root, await realpath(abs), folder)
    }
}

/** {@link refuseDotFolder} for the real place `real` that `folder` was found to lead to. */
function refuseDotPlace(root: string, real: string, folder: string): void {
    if (real !== root && !real.startsWith(root + sep)) return
    const inside = real.slice(root.length + 1)
    if (inside.split(sep).some(p => p.startsWith('.')))
        throw new AppError(
            'NOTE_BAD_FOLDER',
            `the folder "${folder}" leads into a hidden folder. choose another folder`,
            400,
        )
}

function graphemes(s: string): string[] {
    return Array.from(
        new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s),
        x => x.segment,
    )
}

const trimEnds = (s: string) => s.replace(/^[. ]+|[. ]+$/g, '')

/** A title made safe as a file name on macOS, Windows and Linux and inside a wikilink. Empty when
 *  nothing usable is left. */
export function safeFileName(title: string): string {
    let name = trimEnds(
        title
            .normalize('NFC')
            .replace(FORBIDDEN_IN_NAME, ' ')
            .replace(/\s+/g, ' '),
    )
    const cut = graphemes(name)
    let kept = ''
    let n = 0
    for (const g of cut) {
        if (n + 1 > MAX_NAME_CHARS) break
        if (Buffer.byteLength(kept + g) > MAX_NAME_BYTES) break
        kept += g
        n++
    }
    // A cut name ends on a whole word, with no comma or dash left hanging.
    if (n < cut.length) kept = kept.replace(/(?<=.{40}) [^ ]*$/u, '').replace(/[\s,;&–—-]+$/u, '')
    name = trimEnds(kept)
    if (name && RESERVED_WINDOWS.test(name.split('.')[0].trim()))
        name = `${name}_`
    if (AGENT_FILES.test(name.trim())) name = `${name}_`
    // `diagram.png.md` is the companion note of an image.
    if (isCompanionable(name)) name = `${name}_`
    return name
}

/** Writes a file that must not exist yet, in the folder whose real place is `real`; false when one does. A write that
 *  fails halfway leaves no file behind, so trying again does not leave a cut-off note beside the whole one. */
async function writeNew(abs: string, real: string, text: string): Promise<boolean> {
    if (worksForAgent()) return createFileAtomic(abs, text, { check: { replaces: true } })
    const name = basename(abs)
    const done = standAt(real, () => {
        let fd: number
        try {
            fd = openSync(name, 'wx')
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
            throw e
        }
        try {
            writeFileSync(fd, text)
        } catch (e) {
            closeSync(fd)
            rmSync(name, { force: true })
            throw e
        }
        closeSync(fd)
        return true
    })
    if (!done) throw ledElsewhere(basename(dirname(abs)))
    return done.result
}

const numbered = (name: string, i: number) => (i === 0 ? `${name}.md` : `${name} ${i}.md`)

/** The path a new note `name` in `folder` gets, as things stand. */
async function firstFree(folder: string, name: string, taken: ReadonlySet<string>): Promise<string> {
    for (let i = 0; ; i++) {
        const file = numbered(name, i)
        if (taken.has(nameKey(file))) continue
        const abs = resolve(folder, file)
        const isThere = await lstat(abs).then(() => true, () => false)
        if (!isThere) return abs
    }
}

/** A file name as `taken` holds it: a link finds a note whatever its case or accent form. */
export const nameKey = (file: string): string => file.normalize('NFC').toLowerCase()

/** Creates `<folder>/<name>.md` (or `<name> 1`, `<name> 2`, …) with `text`, failing over to the
 *  next name when the filesystem says one exists, or when `taken` holds it (`nameKey` of a file name). Folders it made are removed again on failure. */
export async function createNewNote(
    vault: string,
    folder: string,
    name: string,
    text: string,
    taken: ReadonlySet<string> = new Set(),
    /** Throws when `folder` is not where it was when the work for this note began. */
    stays: () => void = folderStays(vault, folder),
): Promise<string> {
    const channel = agentChannel()
    const entries = channel ? await agentDenyEntries(vault) : []
    const absFolder = resolve(vault, folder)
    const first = await firstFree(absFolder, name, taken)
    checkOutsideWrite(first, { replaces: true, ahead: true })
    // Known before it is made, so one that fails halfway is undone too.
    const firstMade = await firstMissing(absFolder)
    try {
        makeFolderFor(first, { replaces: true })
        // The folder may have become a link since it was checked.
        const real = await realpath(absFolder)
        refuseDotPlace(await realpath(vault), real, folder)
        stays()
        for (let i = 0; i < 10000; i++) {
            const file = numbered(name, i)
            if (taken.has(nameKey(file))) continue
            const rel = folder ? `${folder}/${file}` : file
            if (channel && isDeniedPath(entries, rel))
                throw new AppError('NOTE_NOT_VISIBLE', NOT_VISIBLE, 403)
            // Under the note's hold: whoever looks for this path and then makes it waits, and finds it.
            if (await holdNote(vault, rel, () => writeNew(resolve(absFolder, file), real, text))) return rel
        }
        throw new AppError(
            'NOTE_NAME_TAKEN',
            'too many notes share that title. rename or move some of them',
            409,
        )
    } catch (e) {
        await removeMade(absFolder, firstMade)
        throw e
    }
}

/** The outermost folder on the way to `abs` that is not there, or undefined. */
export async function firstMissing(abs: string): Promise<string | undefined> {
    let missing: string | undefined
    for (let dir = abs; ; dir = dirname(dir)) {
        try {
            await lstat(dir)
            return missing
        } catch {
            missing = dir
        }
        if (dirname(dir) === dir) return missing
    }
}

/** Removes the folders `mkdir -p` created, deepest first, while they are empty. */
export async function removeMade(abs: string, firstMade: string | undefined) {
    if (!firstMade) return
    let dir = abs
    while (dir === firstMade || dir.startsWith(firstMade + sep)) {
        try {
            await rmdir(dir)
        } catch {
            return
        }
        if (dir === firstMade) return
        dir = resolve(dir, '..')
    }
}
