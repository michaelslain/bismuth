// core/src/linkFix/moveLinks.ts
// A move or rename that the links follow: every link in the vault that led to something before the move
// leads to the same thing after it (followMove.ts). It stands above moveEntrySynced, which moves the
// entry alone: putting a daemon's run back and restoring from the trash move files whose links are right.
//
// The move comes first and never fails over a link. The links are looked for once it is done, so one that was
// saved while the move waited is found. Then each file with a link to change is read again under its own hold and
// written whole or not at all, at the very file that was read, so a save made meanwhile is kept, and a stop halfway
// leaves the rest of the links as they were. Moving the entry back puts the text back (moveStore.ts).
//
// An agent's move leaves the notes hidden from it alone and writes down that it did; the app finishes them as the
// person (finishOwed, owedMoves.ts).
import { getFileAccess, type FileAccess } from '../fileAccess'
import { mapWithConcurrency } from '../concurrency'
import { sidecarPairs } from '../files'
import { linkPlaces, type MovedLinks } from '../linkFollow'
import { plansFollow } from '../planMove'
import { holdNote } from '../noteWriteLock'
import { isBasePath } from '../bases/basePath'
import { AppError } from '../error'
import { noteEdit } from '../definitionNotes'
import { sharingKeptPlaces, worksForAgent } from '../outsideWrite'
import type { VisibilityChannel } from '../visibility'
import { followBase, followNote, keyOf, mayHoldRefs, placeOf, refsIn, type Followed, type Move } from './followMove'
import { mdPlaces } from './mdLinks'
import { changeDone, finishingAlone, hashOf, type DoneMove, type Names } from './moveStore'
import { owe, owedMoves, settleOwed, type OwedMove } from './owedMoves'
import { applyEdits, type Edit } from './rewrite'
import { allNotes, decodeText, serial } from './service'

export type MoveLinksOpts = {
    /** Files the caller may not write: they are left alone, and not named in the answer. */
    skip?: (path: string) => boolean
    /** Runs the writes of `paths`, right before the first of them. */
    around?: <T>(paths: string[], write: () => Promise<T>) => Promise<T>
    /** The agent the move is for: with `skip`, what is hidden from it is written down for the app to finish. */
    agent?: VisibilityChannel | null
}

const WRITES_AT_ONCE = 8

const trimmed = (rel: string) => rel.split(/[\\/]+/).filter(s => s !== '' && s !== '.').join('/')

const fold = (s: string) => s.normalize('NFC').toLowerCase()

/** `rel` as the vault spells it: a disk may open a name written in another case or with split accents. */
function spelled(rel: string, files: string[]): string {
    if (files.some(f => f === rel || f.startsWith(`${rel}/`))) return rel
    const count = rel.split('/').length
    const cut = (f: string) => f.split('/').slice(0, count).join('/')
    const file = files.find(f => fold(cut(f)) === fold(rel))
    return file === undefined ? rel : cut(file)
}

/** Where each path is once `from` is at `to`, with what goes along with a file. */
function movedPath(from: string, to: string): (path: string) => string {
    const along = new Map(sidecarPairs(from, to).map(p => [p.from, p.to]))
    return path => {
        if (path === from) return to
        if (path.startsWith(`${from}/`)) return to + path.slice(from.length)
        return along.get(path) ?? path
    }
}

type Todo = { path: string; m: Move & { note: { was: string; now: string } }; names?: Names; back?: { hash: string; back: Edit[] }; read?: { text: string } }

function followed(text: string, { path, m, names }: Todo): Followed {
    const undone = names && { kept: new Set(names.kept), written: new Set(names.written), isSame: names.hash === hashOf(text) }
    const move = undone ? { ...m, undone } : m
    return isBasePath(path) ? followBase(text, move) : followNote(text, move)
}

type Undone = Pick<DoneMove, 'texts' | 'names'>

/** Takes what the last move that brought `to` from `from` did out of the kept ones, for the files that are `mine`: an
 *  agent leaves what was done in the notes hidden from it. Has the rest know their files by the names these have after
 *  this move. */
async function takeDone(root: string, { from, to, at }: Step, mine: (path: string) => boolean): Promise<Undone> {
    const taken: Undone = { texts: {}, names: {} }
    await changeDone(root, moves => {
        let isChanged = false
        const rest: DoneMove[] = []
        for (const d of moves.toReversed()) {
            const isBack = d.from === to && d.to === from
            const left = <V>(byPath: Record<string, V>, out: Record<string, V>): Record<string, V> => {
                const kept: [string, V][] = []
                for (const [path, v] of Object.entries(byPath)) {
                    if (isBack && mine(path)) out[path] ??= v
                    else kept.push([at(path), v])
                    isChanged ||= isBack || at(path) !== path
                }
                return Object.fromEntries(kept)
            }
            const next = { ...d, texts: left(d.texts, taken.texts), names: left(d.names, taken.names) }
            if (Object.keys(next.texts).length || Object.keys(next.names).length) rest.unshift(next)
        }
        return isChanged ? rest : null
    })
    return taken
}

/** The edits that take `edits`, made to `text`, back. */
function reversed(text: string, edits: Edit[]): Edit[] {
    let shift = 0
    return edits.map(e => {
        const start = e.start + shift
        shift += e.text.length - (e.end - e.start)
        return { start, end: start + e.text.length, text: text.slice(e.start, e.end) }
    })
}

/** Every note and base that holds a link, with its text. */
async function linkTexts(fa: FileAccess, root: string): Promise<{ path: string; text: string }[]> {
    const bases = await mapWithConcurrency(await fa.listBases(root), 32, async path => ({
        path,
        text: await fa.readNote(root, path).catch(() => ''),
    }))
    return [...(await allNotes(fa, root)), ...bases].filter(n => mayHoldRefs(n.text))
}

/** Runs `move`, which takes `from` to `to` (vault-relative), and has the links follow. Throws what `move`
 *  throws, with no link changed. */
export function moveWithLinks<T>(
    root: string,
    fromRel: string,
    toRel: string,
    move: () => Promise<T>,
    opts: MoveLinksOpts = {},
): Promise<{ moved: T; links: MovedLinks }> {
    return serial(root, async () => {
        const fa = await getFileAccess()
        // the person's own process may: what an agent's move left is in the way of what this one finds
        if (!opts.agent) await finishNow(fa, root, opts.around, true)
        // what cannot be read here must not stop a move
        const files = await fa.listFiles(root).catch(e => {
            console.error('[move] could not read the links', e)
            return null
        })
        const from = spelled(trimmed(fromRel), files ?? [])
        const isMoving = movedPath(from, trimmed(toRel))
        // asked now, while the entry is where the answer is about
        const closed = new Set(files?.filter(f => isMoving(f) !== f && opts.skip?.(f)))
        const moved = await move()
        const links: MovedLinks = { notes: [], left: [] }
        if (!files) return { moved, links }
        try {
            const now = await fa.listFiles(root)
            const to = spelled(trimmed(toRel), now)
            // written down first: the app may finish it while the links here are followed
            if (opts.agent && opts.skip)
                try {
                    owe(root, [{ from, to, channel: opts.agent }])
                } catch (e) {
                    console.error(`[move] the move of ${from} could not be written down`, e)
                }
            const at = movedPath(from, to)
            const hidden = opts.skip && hiddenFrom(opts.skip, at, files, closed)
            await followAll(fa, root, { from, to, at, files, now, hidden }, opts, links)
        } catch (e) {
            console.error(`[move] the links to ${from} did not all follow`, e)
        }
        return { moved, links }
    })
}

/** Which files the caller may not see, by their names before the move; `closed` are those among the moved ones. */
function hiddenFrom(skip: (path: string) => boolean, at: (path: string) => string, files: string[], closed: Set<string>) {
    const known = new Map<string, boolean>()
    const isHidden = (path: string): boolean => {
        if (!path.endsWith('/')) return at(path) === path ? skip(path) : closed.has(path)
        const dir = path.slice(0, -1)
        if (at(dir) === dir) return skip(dir)
        const inside = files.filter(f => f.startsWith(path))
        return inside.length > 0 && inside.every(f => closed.has(f))
    }
    return (path: string): boolean => {
        const was = known.get(path) ?? isHidden(path)
        known.set(path, was)
        return was
    }
}

type Step = {
    from: string
    to: string
    at: (path: string) => string
    /** The vault's files before the move and after it. */
    files: string[]
    now: string[]
    hidden?: (path: string) => boolean
    /** Where a file of after this move is now, when more moves came since. */
    later?: Map<string, string>
    /** The texts, for steps that follow each other. */
    texts?: { path: string; text: string }[]
}

/** Links by a folder with nothing in it lead there too. */
const emptyAt = (path: string, files: string[]) => (files.some(f => f === path || f.startsWith(`${path}/`)) ? [] : [path])

/** The files whose write failed. */
async function followAll(fa: FileAccess, root: string, step: Step, opts: MoveLinksOpts, out: MovedLinks): Promise<string[]> {
    const { from, to, at, files, now, hidden, later } = step
    const wasAt = new Map(files.map(f => [at(f), f]))
    const nowAt = later && new Map([...later].map(([path, today]) => [today, path]))
    const undone = await takeDone(root, step, path => !opts.skip?.(later?.get(at(path)) ?? at(path)))
    const [wasEmpty, isEmpty] = later ? [[], []] : [emptyAt(from, files), emptyAt(to, now)]
    const all: Move = {
        before: linkPlaces(files, wasEmpty),
        after: linkPlaces(now, isEmpty),
        md: { before: mdPlaces(files, wasEmpty), after: mdPlaces(now, isEmpty) },
        moved: dirAware(at),
        hidden,
    }

    const record: DoneMove = { from, to, texts: {}, names: {} }
    const todo: Todo[] = []
    const failed: string[] = []
    const changed = new Map<string, { before: string; after: string }>()
    let pause = performance.now()
    for (const read of step.texts ?? (await linkTexts(fa, root))) {
        const { path, text } = read
        if (performance.now() - pause > 50) {
            await new Promise(r => setTimeout(r, 0))
            pause = performance.now()
        }
        const then = nowAt?.get(path) ?? path
        const was = wasAt.get(then) ?? then
        if ((!later && hidden?.(was)) || opts.skip?.(path)) continue
        const m = { ...all, note: { was, now: then } }
        const one: Todo = { path, m, names: undone.names[was], back: undone.texts[was] }
        const f = followed(text, one)
        if (f.kept.length) record.names[then] = { kept: f.kept, written: f.written, hash: hashOf(f.text) }
        if (one.back || f.links > 0) todo.push({ ...one, read })
        else if (f.left > 0) out.left.push(path)
    }
    if (todo.length) {
        const write = () => sharingKeptPlaces(() =>
            mapWithConcurrency(todo, WRITES_AT_ONCE, async one => {
                const { path } = one
                try {
                    const change = await holdNote(root, path, () => rewrite(fa, root, one, opts.skip))
                    if (change.left > 0) out.left.push(path)
                    if (one.read) one.read.text = change.after
                    if (change.after === change.before) return
                    out.notes.push(path)
                    changed.set(path, { before: change.before, after: change.after })
                    // a cron run that ends leaves a definition as the person's own move made it
                    if (!opts.agent && !worksForAgent()) noteEdit(root, path, change.before, change.after)
                    const hash = hashOf(change.after)
                    const at = one.m.note.now
                    const names = record.names[at]
                    if (names) names.hash = hash
                    record.texts[at] = { hash, back: reversed(change.before, change.edits) }
                } catch (e) {
                    console.error(`[move] the links in ${path} could not be changed`, e)
                    out.left.push(path)
                    failed.push(path)
                }
            }),
        )
        await (opts.around ? opts.around(todo.map(t => t.path), write) : write())
    }
    const known = new Set([...files, ...files.map(at)])
    // moved on by another process meanwhile
    const others = later ? [] : [...changed.keys()].filter(p => !known.has(p))
    const carried = [...files.map(was => ({ was, now: at(was) })), ...others.map(p => ({ was: p, now: p }))]
        .map(f => ({ ...f, today: later?.get(f.now) ?? f.now }))
        .filter(({ was, today }) => (later || !hidden?.(was)) && !opts.skip?.(today))
    await plansFollow(fa, root, carried, changed).catch(e => console.error(`[move] the plan of the calendar did not follow ${from}`, e))
    out.notes.sort()
    out.left.sort()
    if (Object.keys(record.texts).length > 0 || Object.keys(record.names).length > 0) await changeDone(root, moves => [...moves, record])
    return failed
}

/** What each channel may not see now. */
async function hiddenNow(root: string, channel: VisibilityChannel): Promise<(path: string) => boolean> {
    const { buildDenyPaths, isDeniedPath } = await import('../visibility')
    const entries = await buildDenyPaths(root, channel)
    return path => isDeniedPath(entries, path)
}

/** How long after an agent wrote a move down the next one of the same file may still be missing. */
const WRITING_MS = 10_000
/** How often one that nothing repeats looks again for it, 100 ms apart. */
const LAST_LOOKS = 5

/** Has the links in the notes that were hidden from an agent follow the moves it made. For the person's own process
 *  only: it reads and writes those notes. True when it waits for a move that is still being written down, which it does
 *  not when nothing calls it again (`isLast`). */
export const finishOwed = (root: string, around?: MoveLinksOpts['around'], isLast = false): Promise<boolean> =>
    serial(root, async () => finishNow(await getFileAccess(), root, around, isLast))

/** Each move is taken off the list before its links follow, and never tried twice: done over, it could take a link that
 *  a later move wrote along. A file that cannot be written keeps its links, as with any move. */
async function finishNow(fa: FileAccess, root: string, around: MoveLinksOpts['around'], isLast: boolean): Promise<boolean> {
    let isWaiting = false
    try {
        if (!owedMoves(root).length) return false
        // the app and `bismuth daemon undo` may both be at it
        await finishingAlone(root, async isHeld => {
            const isHidden = { chat: await hiddenNow(root, 'chat'), daemon: await hiddenNow(root, 'daemon') }
            const look = async () => {
                const owed = owedMoves(root)
                const steps = owed.length ? replayed(owed, await fa.listFiles(root), isHidden) : []
                const placed = new Set(steps.map(s => s.id))
                const lost = owed.filter(o => !placed.has(o.id))
                return { steps, lost, isEarly: lost.some(o => Math.abs(Date.now() - o.at) < WRITING_MS) }
            }
            let { steps, lost, isEarly } = await look()
            // an agent writes a move down right after it, so a short wait finds it
            for (let i = 0; isLast && isEarly && i < LAST_LOOKS; i++) {
                await new Promise(r => setTimeout(r, 100))
                ;({ steps, lost, isEarly } = await look())
            }
            isWaiting = !isLast && isEarly
            if (isWaiting) return
            if (!steps.length && !lost.length) return
            const texts = await linkTexts(fa, root)
            const failed = new Set<string>()
            settleOwed(root, lost.map(o => o.id))
            for (const { step, move, id } of steps) {
                if (!isHeld()) return
                if (!settleOwed(root, [id])) return
                const skip = (path: string) => failed.has(path) || !isHidden[move.channel](path)
                // a file that missed one move misses the rest: they could take a link that means another file by now
                for (const path of await followAll(fa, root, { ...step, texts }, { around, skip, agent: move.channel }, { notes: [], left: [] })) failed.add(path)
            }
        })
    } catch (e) {
        console.error('[move] the links an agent left did not all follow', e)
    }
    return isWaiting
}

type Owed = { id: string; at: number; move: OwedMove }

/** `owed` as they happened, told from the files of `today`: what was at a path before each, and after it. */
function replayed(owed: Owed[], today: string[], isHidden: Record<VisibilityChannel, (path: string) => boolean>): (Owed & { step: Step })[] {
    const out: (Owed & { step: Step })[] = []
    let now = today
    let later = new Map(today.map(f => [f, f]))
    for (const one of owed.toReversed()) {
        const { move } = one
        const { from, to } = move
        // taken away or moved on by something that wrote nothing down: what it was is not known
        const gone = now.filter(f => f === to || f.startsWith(`${to}/`))
        if (!gone.length) continue
        // an agent cannot move what is hidden from it, so this one did not happen
        const hides = isHidden[move.channel]
        if ([from, to, ...gone, ...gone.map(f => later.get(f)!)].some(hides)) continue
        const back = movedPath(to, from)
        const files = [...new Set(now.map(back))]
        const there = new Set(now)
        const at = movedPath(from, to)
        // a file made since at the old name may be the one a link means
        const hidden = (path: string) => (path.endsWith('/') ? at(path.slice(0, -1)) !== path.slice(0, -1) && now.some(f => f.startsWith(path)) : at(path) !== path && there.has(path))
        out.unshift({ ...one, step: { from, to, at, files, now, hidden, later } })
        const next = new Map<string, string>()
        for (const f of now) if (!next.has(back(f)) || back(f) !== f) next.set(back(f), later.get(f)!)
        later = next
        now = files
    }
    return out
}

/** How often a file that another program writes at the same moment is read again. */
const TRIES = 3

/** Runs under the file's hold. */
async function rewrite(fa: FileAccess, root: string, one: Todo, skip?: (path: string) => boolean) {
    const { path, back } = one
    let change = { before: '', after: '', left: 0, edits: [] as Edit[] }
    const next = (bytes: Uint8Array): Uint8Array | null => {
        const text = decodeText(bytes)
        if (skip?.(path)) throw new AppError('EINVAL', 'the file was replaced', 409)
        // the words of before the move, while nobody wrote since
        const before = back?.hash === hashOf(text) ? applyEdits(text, back.back) : null
        const f = before !== null && canGoBack(before, text, one) ? { text: before, left: 0, edits: back!.back } : followed(text, one)
        change = { before: text, after: f.text, left: f.left, edits: f.edits }
        return f.text === text ? null : new TextEncoder().encode(f.text)
    }
    if (!fa.changeBinary) {
        const bytes = next(await fa.readBinary(root, path))
        if (bytes) await fa.writeBinary(root, path, bytes)
        return change
    }
    for (let i = 1; ; i++) {
        try {
            await fa.changeBinary(root, path, next)
            return change
        } catch (e) {
            if (i === TRIES || (e as { code?: string }).code !== 'ESTALE') throw e
        }
    }
}

/** Whether each link of `before`, the text of before the move, leads, now that it is taken back, to where the one in
 *  `after` led. */
function canGoBack(before: string, after: string, { path, m, names }: Todo): boolean {
    const was = refsIn(before, isBasePath(path))
    const now = refsIn(after, isBasePath(path))
    const kept = new Set(names?.kept)
    return was.length === now.length && now.every((ref, i) => {
        const old = was[i]!
        if (ref.kind !== old.kind) return false
        if (ref.raw === old.raw && kept.has(keyOf(ref, ref.raw))) return true
        const place = placeOf(ref, ref.raw, m, 'before')
        const next = placeOf(old, old.raw, m, 'after')
        if (!place || !next) return ref.raw === old.raw && !place && !next
        return next.path === m.moved(place.path) && (next.sure || ref.raw === old.raw)
    })
}

/** `at` for a place: a folder's ends in `/`. */
const dirAware = (at: (path: string) => string) => (path: string) => (path.endsWith('/') ? `${at(path.slice(0, -1))}/` : at(path))
