// The memory notes an agent may be shown. A memory note is hidden by its own `visibility`; this adds the notes a link in
// place of the graph, or of a folder on the way to it, leads to in a hidden folder, and a note that is one file with a
// hidden one. Every reader that hands memory to an
// agent loads it here: the brain, recall in a prompt, `ask`, the brain report, the now facts and the recall tools.
import { lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isSameVersion, loadNoteVersions } from '../../memory/src/noteCache'
import type { LoadedNote } from '../../memory/src/noteCache'
import type { MemoryNote } from '@bismuth/memory'
import { readFolderVisibilitySync } from './folderVisibility'
import { readHere, standIn } from './standIn'
import { isProtectedPlace } from './strayLink'
import { buildDenyPaths, changedElsewhere, isDeniedPath, leadsTo, normalizeForCompare } from './visibility'
import type { DenyEntry, VisibilityChannel } from './visibility'
import { closedPlaceCheck } from './visibilityCliGate'

export type ShownMemory = {
    notes: MemoryNote[]
    /** The whole text of the file of one of `notes`; null when that file is no longer the one that was judged. */
    textOf: (note: MemoryNote) => string | null
}

/** The vault `dir` is the memory graph of, by its place in it; null for a graph kept anywhere else. */
export function vaultOfMemory(dir: string): string | null {
    const vault = resolve(dir, '..', '..')
    return resolve(dir) === join(vault, '.daemon', 'memory') ? vault : null
}

/** How often a load starts over: each time a file or folder of the graph changed under it. */
const TRIES = 3

/** How long what is closed is remembered: it takes a walk of the whole vault, and a turn recalls after every batch of
 *  tools. A changed rule, of another vault too, note or place of the graph counts at once, and so does a hidden folder that becomes a link;
 *  a new link deep in one may take this long. */
const REMEMBER_MS = 10_000
const closedChecks = new Map<string, { basis: string; until: number; list: Promise<DenyEntry[]>; check: Promise<(real: string) => boolean> }>()

/** `notes` were read before: the check knows every file that is there when it is made. */
async function closedCheck(vault: string, channel: VisibilityChannel, real: string, notes: LoadedNote[]): Promise<(real: string) => boolean> {
    const key = `${channel}:${vault}`
    const read = readFolderVisibilitySync(vault)
    if (!read.ok) return closedPlaceCheck(vault, channel) // which says why it cannot tell
    const rules = Object.entries(read.map).map(([folder, level]) => [folder, level, leadsTo(join(vault, folder))])
    const basis = JSON.stringify([real, rules, notes.map(n => [n.note.name, ...Object.values(n.version)])])
    const last = closedChecks.get(key)
    if (last && last.basis === basis && Date.now() < last.until && !(await changedElsewhere(await last.list))) return last.check
    const list = buildDenyPaths(vault, channel)
    const check = closedPlaceCheck(vault, channel, () => list)
    closedChecks.set(key, { basis, until: Date.now() + REMEMBER_MS, list, check })
    check.catch(() => closedChecks.delete(key))
    return check
}

const isSamePlace = (a: string, b: string) => normalizeForCompare(a) === normalizeForCompare(b)
const folderOf = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf('/')))
const fileOf = (name: string) => `${name.slice(name.lastIndexOf('/') + 1)}.md`

/**
 * The notes of the graph at `dir` whose files are in no place closed to `channel`. A script can lead a link elsewhere
 * between any two looks at a path, so a note counts only when, after it was read, the file it was read from is found
 * standing in the folder that was judged. Throws when what is hidden cannot be told.
 */
export async function loadShownMemory(dir: string, channel: VisibilityChannel): Promise<ShownMemory> {
    const graph = resolve(dir)
    const vault = vaultOfMemory(graph)
    if (!vault) return shownFrom(graph, await loadNoteVersions(graph))
    const own = join(leadsTo(vault), '.daemon', 'memory')
    for (let i = 1; ; i++) {
        const read = await loadNoteVersions(graph).catch(e => {
            if (i === TRIES) throw e
        })
        if (!read) continue
        const real = leadsTo(graph)
        // only a link can lead the graph to notes that are hidden by more than their own level, or a second name of the file
        const isOwn = isSamePlace(real, own)
        const isClosed = isOwn ? () => false : await closedCheck(vault, channel, real, read)
        const isShut = (at: string) => !isOwn && (isClosed(at) || isProtectedPlace(vault, at))
        const found = foundIn(real, read)
        if (found.length < read.length && i < TRIES) continue
        if (isOwn && found.some(n => n.version.nlink > 1)) {
            const denied = await buildDenyPaths(vault, channel)
            return shownFrom(real, found.filter(({ note, version }) => version.nlink === 1 || !isDeniedPath(denied, join('.daemon/memory', folderOf(note.name), fileOf(note.name)))))
        }
        return shownFrom(real, found.filter(({ note }) => !isShut(join(real, folderOf(note.name), fileOf(note.name)))))
    }
}

/** Those of `read` whose files are in the graph at `real` as they were read. */
function foundIn(real: string, read: LoadedNote[]): LoadedNote[] {
    return [...Map.groupBy(read, n => folderOf(n.note.name))].flatMap(([folder, notes]) => {
        const isThere = ({ note, version }: LoadedNote) => {
            const st = lstatSync(fileOf(note.name), { throwIfNoEntry: false })
            return st !== undefined && isSameVersion(version, st)
        }
        const at = join(real, folder)
        return standIn(at, here => (isSamePlace(here, at) ? notes.filter(isThere) : [])) ?? []
    })
}

function shownFrom(real: string, loaded: LoadedNote[]): ShownMemory {
    const byNote = new Map(loaded.map(l => [l.note, l]))
    const textOf = (note: MemoryNote) => {
        const read = byNote.get(note)
        const at = join(real, folderOf(note.name))
        try {
            return (
                standIn(at, here => {
                    if (!read || !isSamePlace(here, at)) return null
                    const text = readHere(fileOf(note.name))
                    // it may have been hidden since
                    return isSameVersion(read.version, lstatSync(fileOf(note.name))) ? text : null
                }) ?? null
            )
        } catch {
            return null
        }
    }
    return { notes: loaded.map(l => l.note), textOf }
}

/** The notes of {@link loadShownMemory} alone. */
export const loadShownNotes = async (dir: string, channel: VisibilityChannel): Promise<MemoryNote[]> => (await loadShownMemory(dir, channel)).notes
