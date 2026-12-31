// What is known of a vault's hidden notes from one look to the next: which were hidden, so that one hidden since is asked
// about once and one that is gone keeps its old copies closed, and what the person was asked and has not answered. It
// names hidden notes, so it is kept in `~/.bismuth/old-copies`, which no agent's shell reads (visibility.ts).
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { nameFoldFor } from '../diskNames'
import { hiddenSet, type HiddenSet } from '../hiddenInChats'
import { isDeniedPath, isNoteEntry, isVisibleToChannel, realOr, resolveFolderVisibility, type VisibilityChannel } from '../visibility'
import { readFolderVisibilityResult } from '../folderVisibility'
import type { Ask, State } from './places'

/** What a vault hides now. */
export type Hidden = {
    /** From the daemon at least: what other vaults' agents are kept from. */
    set: HiddenSet
    /** The files among it, by the number of each on the disk. */
    files: Record<string, number>
    /** The notes and the folders hidden from every agent. */
    notes: string[]
    folders: string[]
    /** Whether a path is hidden, or would be if a file were there. */
    isHidden(path: string, channel?: VisibilityChannel): boolean
}

/** Throws when the vault does not say what it hides. */
export async function hiddenNow(vault: string): Promise<Hidden> {
    const [set, chat, rules] = await Promise.all([hiddenSet(vault, 'daemon'), hiddenSet(vault, 'chat'), readFolderVisibilityResult(vault)])
    if (!rules.ok) throw new Error(rules.reason)
    const fold = nameFoldFor(vault)
    const files: Record<string, number> = {}
    const at = (rel: string) => statSync(join(vault, rel), { throwIfNoEntry: false })
    for (const e of set.entries.filter(isNoteEntry)) {
        const st = at(e.rel)
        if (st?.isFile() && !e.rel.startsWith('.trash/')) files[e.rel] = st.ino
    }
    return {
        set,
        files,
        notes: chat.entries.filter(isNoteEntry).map(e => e.rel).filter(rel => rel in files),
        folders: chat.folders,
        isHidden: (path, channel = 'daemon') => {
            const { entries } = channel === 'chat' ? chat : set
            return isDeniedPath(entries, path) || (!at(path) && !isVisibleToChannel(resolveFolderVisibility(path, rules.map, fold), channel))
        },
    }
}

/** Where the hidden note is that was at `path` at the last look: under another name when it was moved. */
function nowAt(path: string, was: State, now: Hidden): string {
    if (path in now.files || !(path in was.closed)) return path
    const news = Object.keys(now.files).filter(p => !(p in was.closed))
    const name = path.slice(path.lastIndexOf('/') + 1)
    const same = news.filter(p => now.files[p] === was.closed[path])
    const named = news.filter(p => p.slice(p.lastIndexOf('/') + 1) === name)
    return same[0] ?? (named.length === 1 ? named[0]! : path)
}

/** The state after a look that found `now`, and what to ask the person about. The first look at a vault asks nothing. */
export function nextState(vault: string, was: State | null, now: Hidden, newId: () => string): { state: State; asks: Ask[] } {
    const closed = { ...was?.closed, ...now.files }
    const shown = Object.keys(closed).filter(p => !(p in now.files) && existsSync(join(vault, p)))
    const state: State = { vault: realOr(vault), closed, shown, hidden: now.notes, folders: now.folders, shut: now.set.folders, asks: (was?.asks ?? []).map(a => ({ ...a, paths: a.paths.map(p => nowAt(p, was!, now)) })) }
    if (!was) return { state, asks: [] }
    const before = new Set(was.hidden)
    // a hidden note that has another name now is no new one
    const gone = was.hidden.filter(p => !(p in now.files))
    const numbers = new Set(gone.map(p => was.closed[p]))
    const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
    const names = new Set(gone.map(nameOf))
    const fresh = now.notes.filter(p => !before.has(p) && !numbers.has(now.files[p]) && !names.has(nameOf(p)))
    const folders = now.folders.filter(f => !was.folders.includes(f) && fresh.some(p => p.startsWith(`${f}/`)))
    const outer = folders.filter(f => !folders.some(o => f.startsWith(`${o}/`)))
    const single = fresh.filter(p => !outer.some(f => p.startsWith(`${f}/`)))
    return {
        state,
        asks: [...outer.map(f => ({ id: newId(), paths: [f], folder: true })), ...(single.length > 0 ? [{ id: newId(), paths: single, folder: false }] : [])],
    }
}
