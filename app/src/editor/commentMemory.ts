// app/src/editor/commentMemory.ts
// What a note's comments were left like: the open card, a comment being written on words of the note,
// and every reply that is typed and not sent. An editor is built anew when its tab is switched away
// from, its pane is closed or its note is opened again, and it starts from here (comments.ts).
//
// Kept by note path. What holds typed words is also written to localStorage under the vault's key, so
// a reload or a restart gives them back; which card was open is not worth that and lives in memory.
// Every window of the app shares that storage, so a write changes only what was typed here.
import type { NoteComment } from '../../../core/src/noteComments'
import { isUnder } from '../fileTreeOps'
import { takeMoved } from '../movedPath'
import { readCache, scopedKey, writeKept } from '../viewCache'

type Span = { from: number; to: number }
/** A comment being written: where it goes, the words there and those before them, to find the place
 *  again in a note that changed since, and what is typed so far. */
export type KeptNew = Span & {
    words: string
    before: string
    after: string
    /** The words stand in the note once, so finding them is finding the place. */
    only: boolean
    text: string
}
export type KeptComments = {
    /** The open card, by `cardKeys`. */
    open?: string
    fresh?: KeptNew
    /** Replies not sent, by the card's key. */
    replies: Record<string, string>
    /** The note was deleted: kept in case that is undone, and not for another note at its path. */
    gone?: boolean
    /** The comments these replies were last matched to, by `cardKeys`. */
    keys?: string[]
}

const STORE_KEY = 'bismuth-comment-drafts-v1'
/** The most notes whose typed words are stored; the one written to longest ago goes first. */
export const KEPT_NOTES = 60
const AROUND = 40

const kept = new Map<string, KeptComments>()
let storeKey: string | undefined
/** Whether storage holds all that was typed; when it is full, only memory does. */
let stored = true

const isEntry = (x: unknown): x is [string, KeptComments] => {
    if (!Array.isArray(x) || typeof x[0] !== 'string') return false
    const { fresh, replies } = (x[1] ?? {}) as KeptComments
    const typed =
        !fresh ||
        ([fresh.from, fresh.to].every(Number.isInteger) &&
            [fresh.words, fresh.before, fresh.after, fresh.text].every(t => typeof t === 'string'))
    return typed && !!replies && Object.values(replies).every(t => typeof t === 'string')
}

const readStored = (): [string, KeptComments][] => {
    const all = storeKey ? readCache<unknown>(storeKey) : undefined
    return Array.isArray(all) ? all.filter(isEntry) : []
}

/** Reads what was typed in this vault before, and keeps what is typed from now on. */
export function persistCommentsFor(scope: string): void {
    storeKey = scopedKey(STORE_KEY, scope)
    for (const [path, entry] of readStored()) if (!kept.has(path)) kept.set(path, entry)
}

/** The start of a name that stands for no note: what is under it is never stored. */
export const UNNAMED = '\u0000'

const typedOf = (k: KeptComments) => (k.fresh?.text.trim() ? k.fresh : undefined)

/** Writes what changed for one note, and only that: another window of the app may hold newer words for
 *  its other comments. */
function store(path: string, was: KeptComments, now: KeptComments): void {
    if (!storeKey || path.startsWith(UNNAMED)) return
    const changed = [...new Set([...Object.keys(was.replies), ...Object.keys(now.replies)])].filter(
        key => was.replies[key] !== now.replies[key],
    )
    const newFresh = JSON.stringify(typedOf(was)) !== JSON.stringify(typedOf(now))
    if (!changed.length && !newFresh && was.gone === now.gone) return
    const all = readStored()
    const old = all.find(([p]) => p === path)?.[1] ?? { replies: {} }
    const replies = { ...old.replies }
    for (const key of changed) {
        if (now.replies[key] === undefined) delete replies[key]
        else replies[key] = now.replies[key]
    }
    // Only its place moved here: another window may have typed on, or sent it.
    const placed = was.fresh && was.fresh.text === now.fresh?.text
    const fresh = !newFresh ? old.fresh : placed ? old.fresh && { ...now.fresh!, text: old.fresh.text } : typedOf(now)
    const rest = all.filter(([p]) => p !== path)
    const entry: [string, KeptComments][] =
        fresh || Object.keys(replies).length
            ? [[path, { ...(fresh && { fresh }), replies, ...(now.gone && { gone: true }) }]]
            : []
    stored = writeKept(storeKey, [...rest, ...entry].slice(-KEPT_NOTES))
}

export const forgetComments = (name: string): void => void kept.delete(name)

export const keptComments = (path: string): KeptComments => kept.get(path) ?? { replies: {} }

/** What an editor that opens `doc` starts from: with what another window typed or sent since. */
export function openKept(path: string, doc: string): KeptComments {
    const now = keptComments(path)
    if (path.startsWith(UNNAMED)) return now
    const next = { ...now, keys: undefined }
    if (storeKey && stored) {
        const disk = readStored().find(([p]) => p === path)?.[1]
        next.replies = disk?.replies ?? {}
        next.fresh = disk?.fresh ?? (typedOf(now) ? undefined : now.fresh)
    }
    if (next.gone) {
        kept.set(path, next)
        const same = !!next.fresh && !!refind(doc, next.fresh)
        keepComments(path, { gone: undefined, ...(!same && { fresh: undefined }) })
        return keptComments(path)
    }
    kept.set(path, next)
    return next
}

/** Changes what is kept for a note. */
export function keepComments(path: string, change: Partial<KeptComments>): void {
    const now = keptComments(path)
    const next = { ...now, ...change }
    kept.set(path, next)
    store(path, now, next)
}

/** The note's comments changed: what each said (`was`) and says (`now`, undefined for one that is gone).
 *  A reply follows its comment to what it goes by now. The same change comes once from every pane that
 *  shows the note, and is followed once. */
export function followReplies(path: string, was: string[], now: (string | undefined)[], keys: string[]): void {
    const entry = keptComments(path)
    if (entry.keys?.length === keys.length && entry.keys.every((k, i) => k === keys[i])) return
    const replies = { ...entry.replies }
    const moves = was.flatMap((k, i) => (now[i] !== undefined && now[i] !== k ? [[k, now[i]!] as const] : []))
    for (const [from] of moves) delete replies[from]
    for (const [from, to] of moves) {
        const text = entry.replies[from]
        // one with nothing typed leaves what is there: it was typed on a comment that read the same
        if (text !== undefined) replies[to] = text
    }
    keepComments(path, { replies, keys })
}

/** Keeps a reply that is typed and not sent; an empty one is forgotten. */
export function keepReply(path: string, key: string, text: string): void {
    const { [key]: _, ...rest } = keptComments(path).replies
    keepComments(path, { replies: text.trim() ? { ...rest, [key]: text } : rest })
}

export const keptNew = (doc: string, at: Span, text: string): KeptNew => {
    const words = doc.slice(at.from, at.to)
    return {
        ...at,
        words,
        before: doc.slice(Math.max(0, at.from - AROUND), at.from),
        after: doc.slice(at.to, at.to + AROUND),
        only: !!words && doc.indexOf(words) === doc.lastIndexOf(words),
        text,
    }
}

/** The words a comment is being written on, in the note as it reads now: at the same place, after the
 *  same text, or the one place they stand. Undefined when that says nothing sure. */
export function refind(doc: string, k: KeptNew): Span | undefined {
    const at = (from: number) => ({ from, to: from + k.words.length })
    // the start of a note has nothing before it, so there what follows says whether it is the same note
    const told = !!(k.words || k.before)
    const holds = (from: number) =>
        doc.startsWith(k.words, from) &&
        doc.slice(0, from).endsWith(k.before) &&
        (told || (from === 0 && doc.startsWith(k.after)))
    if (k.to <= doc.length && holds(k.from)) return at(k.from)
    const find = k.words || k.before
    const all: number[] = []
    if (find) for (let i = doc.indexOf(find); i !== -1; i = doc.indexOf(find, i + 1)) all.push(k.words ? i : i + find.length)
    const same = all.filter(holds)
    if (same.length === 1) return at(same[0])
    return k.only && all.length === 1 ? at(all[0]) : undefined
}

/** Where a comment being written goes in the note as it reads now: on the same words, or else on no
 *  words at the spot, never on other words. */
export function placeKept(doc: string, k: KeptNew): Span {
    const spot = Math.min(k.from, doc.length)
    return refind(doc, k) ?? { from: spot, to: spot }
}

/** What each comment goes by in what is kept, in order: its words and what it says, not its offset or its
 *  number, so it is found again in a note that changed. Two that read the same are told apart by their
 *  order. */
export function cardKeys(comments: readonly NoteComment[]): string[] {
    const seen = new Map<string, number>()
    return comments.map(c => {
        const key = `${c.anchor?.text ?? ''}\u0000${c.entries[0]?.text ?? ''}`
        const n = seen.get(key) ?? 0
        seen.set(key, n + 1)
        return n ? `${key}\u0000${n}` : key
    })
}

if (typeof window !== 'undefined') {
    // A rename or a move, of the note or of a folder it is in, takes them along.
    window.addEventListener('bismuth-moved', e => {
        const { from, to } = (e as CustomEvent<{ from: string; to: string }>).detail
        for (const [path, entry] of takeMoved(kept, from, to)) {
            store(from + path.slice(to.length), entry, { replies: {} })
            kept.set(path, entry)
            store(path, { replies: {} }, entry)
        }
    })
    // Told before the note is gone, and a delete can fail or be undone: nothing is dropped here.
    window.addEventListener('bismuth-deleted', e => {
        const gone = (e as CustomEvent<string>).detail
        for (const path of kept.keys()) if (isUnder(path, gone)) keepComments(path, { gone: true })
    })
}

/** Test seam. */
export function __forgetComments(): void {
    kept.clear()
    storeKey = undefined
    stored = true
}
