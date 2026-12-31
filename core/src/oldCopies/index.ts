// The old copies of hidden notes: finding them, keeping them where no agent of another vault reads them, taking them out for
// good, and asking the person which. They are in the vault's history (history.ts), in what the doctor saved before a repair
// (repairs.ts) and in the error log (errors.ts). docs/vault/old-copies.md says what each choice does.
import { randomUUID } from 'node:crypto'
import { isNoteEntry, realOr } from '../visibility'
import { snapshotMessage } from '../backup'
import { nameFoldFor } from '../diskNames'
import type { HiddenSet } from '../hiddenInChats'
import { closeErrors, dropErrors, errorsOf } from './errors'
import { closeHistory, dropHistory, isInHistory, oldVersions, readHistory, type History } from './history'
import type { Line } from './lines'
import { closeRepairs, dropRepairs, repairsOf, whyRepairsStay } from './repairs'
import { whyStays } from './rewrite'
import { loadState, saveState } from './known'
import { hiddenNow, nextState, type Hidden } from './state'
import { hasClosed, type Ask, type State } from './places'
import type { CopyPlace, OldCopies, PlaceCopies } from './types'

export type { OldCopies, PlaceCopies, CopyPlace } from './types'

const iso = (seconds: number) => new Date(seconds * 1000).toISOString()

type Mine = {
    /** Whether the vault's history followed to this line is one of the notes'. */
    isMine(line: Line): boolean
    history: History | null
    /** Whether a file saved elsewhere was, by the hash that git gives its text. One that no snapshot has may be a note
     *  that had the name before. */
    wasMine(path: string, blob: string): boolean
}

/** The notes at `paths` and what is in the folders among them, as far as they are hidden. A file that is gone is not
 *  among them: it may be a note that is elsewhere now. */
async function mineAt(vault: string, now: Hidden, paths: string[], read?: Promise<History | null>): Promise<Mine> {
    const fold = nameFoldFor(vault)
    const wanted = new Set(paths.map(p => fold(p)))
    const folders = paths.filter(p => now.folders.some(f => p === f || p.startsWith(`${f}/`)) && !(p in now.files)).map(p => fold(p))
    const isMine = ({ end, isAlive }: Line) => {
        const p = fold(end)
        return isAlive && (wanted.has(p) || folders.some(f => p.startsWith(`${f}/`))) && now.isHidden(end, 'chat')
    }
    const history = await (read ?? readHistory(vault, isMine))
    return {
        isMine,
        history,
        wasMine(path, blob) {
            const same = history?.versions.filter(v => v.blob === blob) ?? []
            return isMine({ end: path, isAlive: true }) && same.length > 0 && same.every(v => isMine(v.line) && history!.isSure(v.line))
        },
    }
}

/** What of `set` is at `paths`, to judge the error log by. */
function setAt(set: HiddenSet, fold: (p: string) => string, paths: string[]): HiddenSet {
    const isAt = (rel: string) => paths.some(p => fold(rel) === fold(p) || fold(rel).startsWith(`${fold(p)}/`))
    return { vault: set.vault, entries: set.entries.filter(e => isNoteEntry(e) && isAt(e.rel)), folders: set.folders.filter(f => paths.includes(f)) }
}

function placeOf(place: CopyPlace, copies: { path: string; at: number }[], stays: string | null): PlaceCopies[] {
    const dated = copies.map(c => c.at).filter(at => at > 0)
    if (copies.length === 0) return []
    return [{
        place,
        copies: copies.length,
        notes: new Set(copies.map(c => c.path)).size,
        ...(dated.length > 0 && { from: iso(dated.reduce((a, b) => Math.min(a, b))), to: iso(dated.reduce((a, b) => Math.max(a, b))) }),
        ...(stays && { stays }),
    }]
}

/** Only what is hidden has old copies to ask about: those of a note that agents may read tell them nothing new. */
function hiddenPaths(now: Hidden, paths: string[]): string[] {
    return paths.filter(p => now.folders.includes(p) || now.isHidden(p, 'chat') || now.folders.some(f => p.startsWith(`${f}/`)))
}

/** {@link findOldCopies} for each of `groups`, with one look at the history. */
export async function findEach(vault: string, groups: string[][], now: Hidden): Promise<OldCopies[]> {
    if (groups.length === 0) return []
    const read = readHistory(vault, l => now.isHidden(l.end, 'chat'))
    const found: OldCopies[] = []
    for (const paths of groups) found.push(await findOldCopies(vault, paths, now, read))
    return found
}

/** The old copies of the hidden notes and folders at `paths`. */
export async function findOldCopies(vault: string, paths: string[], now?: Hidden, read?: Promise<History | null>): Promise<OldCopies> {
    now ??= await hiddenNow(vault)
    const at = hiddenPaths(now, paths)
    const { isMine, history, wasMine } = await mineAt(vault, now, at, read)
    const [old, saved] = await Promise.all([history ? oldVersions(vault, history, isMine) : [], repairsOf(vault, wasMine)])
    const errors = errorsOf(vault, setAt(now.set, nameFoldFor(vault), at)).map(e => ({ path: '', at: Date.parse(e.ts) / 1000 }))
    const places = [
        ...placeOf('history', old.map(v => ({ path: v.line.end, at: v.at })), old.length > 0 ? await whyStays(vault) : null),
        ...placeOf('repairs', saved, saved.length > 0 ? await whyRepairsStay() : null),
        ...placeOf('errors', errors, null),
    ]
    return { paths: at, folder: at.length === 1 && now.folders.includes(at[0]!), total: places.reduce((n, p) => n + (p.stays ? 0 : p.copies), 0), places }
}

/** One look at a time for each vault, and one more when something changed during it. */
const looks = new Map<string, { now: Promise<State>; again?: Promise<State> }>()

/**
 * Look at what the vault hides now, close the old copies of it, and add what was hidden since the last look to what the
 * person is asked. Runs after each change of a note or of the rules and after each snapshot.
 */
export function followOldCopies(vault: string): Promise<State> {
    const key = realOr(vault)
    const running = looks.get(key)
    if (running) return (running.again ??= running.now.catch(() => {}).then(() => followOldCopies(vault)))
    const entry = { now: look(vault).finally(() => looks.delete(key)) }
    looks.set(key, entry)
    return entry.now
}

async function look(vault: string): Promise<State> {
    const now = await hiddenNow(vault)
    const was = loadState(vault)
    const nothing = Object.keys(now.files).length === 0 && now.set.folders.length === 0
    const { state: noted, asks } = nextState(vault, was, now, randomUUID)
    // the new questions with it: a look that fails from here on must not forget them
    const state = { ...noted, asks: [...noted.asks, ...asks] }
    // a vault that never hid anything has nothing closed
    if (nothing && !was) {
        saveState(state)
        return state
    }
    if (nothing && !hasClosed(was!)) return was!
    // saved first: what is written from here on is then kept with the closed copies
    saveState(state)
    await closeCopies(vault, now, state)
    const waiting: Ask[] = []
    const all = await findEach(vault, state.asks.map(a => a.paths), now)
    for (const [i, ask] of state.asks.entries()) {
        const found = all[i]!
        // what cannot be deleted leaves nothing to choose
        // and a note that no snapshot has under this name yet may turn out to have some
        const isNew = found.paths.some(p => p in now.files) && !(await isInHistory(vault, found.paths))
        if (found.total > 0 || isNew) waiting.push({ ...ask, paths: found.paths })
    }
    // an answer may have come meanwhile
    const latest = loadState(vault)
    const answered = new Set(state.asks.filter(a => !latest?.asks.some(l => l.id === a.id)).map(a => a.id))
    const next = { ...state, asks: waiting.filter(a => !answered.has(a.id)) }
    saveState(next)
    return next
}

async function closeCopies(vault: string, now: Hidden, state: State): Promise<void> {
    const former = new Set(Object.keys(state.closed).filter(p => !now.isHidden(p)))
    const isGone = (p: string) => former.has(p) && !state.shown.includes(p)
    const failed: unknown[] = []
    // one that fails leaves the others to be closed
    for (const close of [
        () => closeHistory(vault, p => now.isHidden(p), new Set(Object.keys(state.closed))),
        () => closeRepairs(vault, p => now.isHidden(p) || isGone(p)),
        async () => closeErrors(vault, now.set, [...former].some(isGone)),
    ])
        await close().catch(e => failed.push(e))
    if (failed.length > 0) throw failed[0]
}

/** What waits for the person's answer, with what there is now of each. */
export async function openAsks(vault: string): Promise<(OldCopies & { id: string })[]> {
    const asks = loadState(vault)?.asks ?? []
    if (asks.length === 0) return []
    const now = await hiddenNow(vault)
    const found = (await findEach(vault, asks.map(a => a.paths), now)).map((f, i) => ({ id: asks[i]!.id, ...f }))
    return found.filter(f => f.total > 0)
}

/** The person answered the question `id`. */
export function closeAsk(vault: string, id: string): void {
    const s = loadState(vault)
    if (s?.asks.some(a => a.id === id)) saveState({ ...s, asks: s.asks.filter(a => a.id !== id) })
}

/** The person keeps the old copies of the notes and folders at `paths`, or of all they are asked about. */
export function keepAsked(vault: string, paths?: string[]): void {
    const s = loadState(vault)
    if (!s) return
    const asks = paths ? s.asks.flatMap(a => (a.paths.some(p => !paths.includes(p)) ? [{ ...a, paths: a.paths.filter(p => !paths.includes(p)) }] : [])) : []
    saveState({ ...s, asks })
}

/**
 * Delete the old copies of the hidden notes and folders at `paths`, and nothing of another note. The notes stay. Resolves to
 * how many went and what stayed. A place that cannot be changed is left as it is, closed.
 */
export async function deleteOldCopies(vault: string, paths: string[]): Promise<{ deleted: number; left: OldCopies }> {
    const now = await hiddenNow(vault)
    const at = hiddenPaths(now, paths)
    const { isMine, wasMine } = await mineAt(vault, now, at)
    const { places } = await findOldCopies(vault, at, now)
    const goes = (place: CopyPlace) => places.some(p => p.place === place && !p.stays)
    let deleted = 0
    // the history last: it tells which of the copies in a backup are the note's
    if (goes('repairs')) deleted += await dropRepairs(vault, wasMine)
    if (goes('errors')) deleted += dropErrors(vault, setAt(now.set, nameFoldFor(vault), at))
    if (goes('history')) deleted += await dropHistory(vault, isMine, snapshotMessage)
    keepAsked(vault, at)
    // what was made anew may hold another hidden note
    await followOldCopies(vault)
    return { deleted, left: await findOldCopies(vault, at) }
}
