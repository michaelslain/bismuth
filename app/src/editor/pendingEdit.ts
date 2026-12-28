// app/src/editor/pendingEdit.ts
//
// What a note's unsaved typing leaves behind when the page goes away before the write finishes.
//
// A reload gives the page no time to wait for a network round trip, and a request that was sent can
// still be refused (a body past the browser's keep-alive limit) or cut off. Storage writes are
// synchronous, so the buffer is stashed there first, with the disk text it was edited from. The next
// time the note opens, `planRecovery` merges the stash into the file as it is by then: edits that
// reached disk are recognised and dropped, edits that did not are three-way-merged in beside
// whatever another writer added meanwhile.
//
// Plain TypeScript over a `Storage`-shaped object; Editor.tsx supplies localStorage and the key.

import { minimalChange } from './normalizeFrontmatter'
import { threeWayMerge } from './saveReconcile'

export interface PendingEdit {
    path: string
    /** The buffer as the person left it. */
    text: string
    /** The disk text this buffer's edits are a delta from: the merge anchor. */
    base: string
    /** Which file `base` was read from (fileOrigin.ts), where known. */
    file?: string
    /** `Date.now()` at the stash. */
    at: number
    /** Typed in a note as it was deleted: for that note alone, back as it was. */
    deleted?: boolean
}

export interface EditStore {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem(key: string): void
}

const PREFIX = 'bismuth-pending-edit-v1'

/** A stash older than this belongs to a note nobody reopened; it is dropped rather than merged
 *  into whatever the note has become. */
export const STASH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** One slot per note per vault; `scope` names the vault (its root path), which outlives a launch
 *  where a backend address does not, and keeps two vaults sharing one origin from reading each
 *  other's stash. */
export const pendingEditKey = (scope: string, path: string): string => `${PREFIX}::${scope}::${path}`

/** False when the store refused the write (full, blocked); the caller still has the network write. */
export function stashPendingEdit(store: EditStore | undefined, key: string, edit: PendingEdit): boolean {
    if (!store) return false
    try {
        store.setItem(key, JSON.stringify(edit))
        return true
    } catch {
        return false
    }
}

/** The stash for `key`; a malformed one is removed and reads as none. */
export function readPendingEdit(
    store: EditStore | undefined,
    key: string,
    now: number = Date.now(),
): PendingEdit | undefined {
    if (!store) return undefined
    try {
        const raw = store.getItem(key)
        if (raw === null) return undefined
        const v = JSON.parse(raw) as Partial<PendingEdit> | null
        if (
            v &&
            typeof v.path === 'string' &&
            typeof v.text === 'string' &&
            typeof v.base === 'string' &&
            typeof v.at === 'number' &&
            now - v.at <= STASH_MAX_AGE_MS
        ) {
            const file = typeof v.file === 'string' ? { file: v.file } : {}
            return { path: v.path, text: v.text, base: v.base, ...file, at: v.at, ...(v.deleted === true ? { deleted: true } : {}) }
        }
        store.removeItem(key)
    } catch {
        try {
            store.removeItem(key)
        } catch {
            /* a blocked store has nothing to clear */
        }
    }
    return undefined
}

/** The slice of `Storage` that lists keys. */
export interface EnumerableStore extends EditStore {
    readonly length: number
    key(index: number): string | null
}

function stashKeys(store: EnumerableStore | undefined): string[] {
    const keys: string[] = []
    try {
        for (let i = 0; i < (store?.length ?? 0); i++) {
            const k = store!.key(i)
            if (k !== null && k.startsWith(`${PREFIX}::`)) keys.push(k)
        }
    } catch {
        /* a blocked store lists nothing */
    }
    return keys
}

/** Removes every stash that is expired or malformed, whatever vault it belongs to: a note nobody
 *  reopens would otherwise keep its stash for good. */
export function sweepPendingEdits(store: EnumerableStore | undefined, now: number = Date.now()): void {
    for (const k of stashKeys(store)) readPendingEdit(store, k, now)
}

/** Whether typing in `path` is still stashed because its save has not landed. Every vault's stashes
 *  share the store and the scope of this one is not known to the caller, so another vault's note of the
 *  same path answers too. It only looks: a stash past its age still counts and stays where it is. */
export function hasPendingEdit(store: EnumerableStore | undefined, path: string): boolean {
    return stashKeys(store).some(k => k.endsWith(`::${path}`))
}

export function clearPendingEdit(store: EditStore | undefined, key: string): void {
    try {
        store?.removeItem(key)
    } catch {
        /* a blocked store has nothing to clear */
    }
}

export type Recovery =
    | { action: 'drop' }
    | { action: 'apply'; text: string; conflict: boolean }

/** Whether the file holds the stashed edit already, with later changes of its own after it: the
 *  request that carried the edit landed and something wrote below it since. The edit is the one
 *  contiguous span that turns `base` into `text`; it has landed when the file reads the same up to
 *  the end of that span and carries on with the text that followed it. A span that reaches the end
 *  of `base` has no text following it, so the file must also no longer hold what the span removed
 *  (a file that is `base` plus appended lines still does). */
function holdsEdit(edit: PendingEdit, disk: string): boolean {
    if (disk === edit.base) return false
    const span = minimalChange(edit.base, edit.text)
    const head = edit.base.slice(0, span.from) + span.insert
    const after = edit.base.slice(span.to, span.to + 32)
    if (!disk.startsWith(head + after)) return false
    const removed = edit.base.slice(span.from, span.to)
    return after !== '' || removed === '' || !disk.slice(head.length).startsWith(removed)
}

/** What opening a note does with its stash, given the file as it is now and which file that is. */
export function planRecovery(edit: PendingEdit, disk: string, file?: string): Recovery {
    // A new note of the same name is not the one that was deleted.
    if (edit.deleted && (!disk || (disk !== edit.base && (!edit.file || edit.file !== file)))) return { action: 'drop' }
    // The write got through (a keep-alive request that landed), or the file already holds it.
    if (disk === edit.text || holdsEdit(edit, disk)) return { action: 'drop' }
    const merge = threeWayMerge(edit.base, edit.text, disk)
    // Nothing of the stash is missing from the file.
    if (merge.text === disk) return { action: 'drop' }
    return { action: 'apply', text: merge.text, conflict: merge.conflict }
}

/** Writes a stash into the note it is for, which was renamed to `to` outside the app, merged into the file as it
 *  is there. Answers where the note lies by then, or null when the typing reached no file. */
export async function landStash(
    stash: PendingEdit,
    to: string,
    io: {
        read(path: string): Promise<string>
        write(path: string, text: string, base: string): Promise<{ conflict: boolean; movedTo?: string }>
    },
): Promise<{ path: string; conflict: boolean } | null> {
    try {
        for (let tries = 0; tries < 5; tries++) {
            const disk = await io.read(to)
            const plan = planRecovery(stash, disk)
            if (plan.action === 'drop') return { path: to, conflict: false }
            const r = await io.write(to, plan.text, disk)
            if (!r.conflict) return { path: to, conflict: plan.conflict }
            to = r.movedTo ?? to
        }
    } catch {
        /* the stash is still there */
    }
    return null
}

/** Which stash a finished save may clear. A save carries the buffer as it stood when it was asked
 *  for, so it covers a stash made before that moment and no later one: a chained save of an older
 *  text finishing after a newer stash leaves that stash alone. */
export function createStashLedger() {
    let tick = 0
    const stamped = new Map<string, number>()
    return {
        /** Called as a stash of `key` is made. */
        stamp(key: string): void {
            stamped.set(key, ++tick)
        },
        /** Called as a save is asked for; pass the result to `clearCovered` when it finishes. */
        mark(): number {
            return tick
        },
        /** Clears the stash of `key` unless it was made after `mark`. */
        clearCovered(store: EditStore | undefined, key: string, mark: number): void {
            const at = stamped.get(key)
            if (at === undefined || at > mark) return
            stamped.delete(key)
            clearPendingEdit(store, key)
        },
    }
}
