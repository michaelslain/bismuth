// core/src/linkFix/moveLinks.ts
// A move or rename that the links follow: every link in the vault that led to something before the move
// leads to the same thing after it (followMove.ts). It stands above moveEntrySynced, which moves the
// entry alone: putting a daemon's run back and restoring from the trash move files whose links are right.
//
// The move comes first and never fails over a link. The links are looked for once it is done, so one that was
// saved while the move waited is found. Then each file with a link to change is read again under its own hold and
// written whole or not at all, at the very file that was read, so a save made meanwhile is kept, and a stop halfway
// leaves the rest of the links as they were. Moving the entry back puts the text back.
import { getFileAccess, type FileAccess } from '../fileAccess'
import { mapWithConcurrency } from '../concurrency'
import { sidecarPairs } from '../files'
import { linkPlaces, type MovedLinks } from '../linkFollow'
import { holdNote } from '../noteWriteLock'
import { isBasePath } from '../bases/basePath'
import { splitWikilinkInner } from '../wikilinkParts'
import { AppError } from '../error'
import { followBase, followNote, type Followed, type Move } from './followMove'
import { allNotes, decodeText, serial } from './service'

export type MoveLinksOpts = {
    /** Files the caller may not write: they are left alone, and not named in the answer. */
    skip?: (path: string) => boolean
    /** Runs the writes of `paths`, right before the first of them. */
    around?: <T>(paths: string[], write: () => Promise<T>) => Promise<T>
}

/** `text` is the file's after the move. */
type Names = { kept: Set<string>; written: Set<string>; text: string }

/** What a move changed, for the move that takes it back. */
type Done = {
    root: string
    from: string
    to: string
    /** By path after the move: the text before it and after it. */
    texts: Map<string, { before: string; after: string }>
    /** By path after the move: the targets it left though they lead elsewhere now, and those it gave to links. */
    names: Map<string, Names>
    size: number
}

const KEPT_MOVES = 50
const KEPT_CHARS = 32 * 1024 * 1024
const WRITES_AT_ONCE = 8
const done: Done[] = []

function remember(d: Done): void {
    done.push(d)
    let size = done.reduce((n, one) => n + one.size, 0)
    while (done.length > KEPT_MOVES || (size > KEPT_CHARS && done.length > 0)) size -= done.shift()!.size
}

/** The last move `to` came from `from` by, taken out of the kept ones. */
function takeDone(root: string, from: string, to: string): Done | undefined {
    const i = done.findLastIndex(d => d.root === root && d.from === to && d.to === from)
    return i === -1 ? undefined : done.splice(i, 1)[0]
}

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

type Todo = { path: string; m: Move; names?: Names; back?: { before: string; after: string } }

function followed(text: string, { path, m, names }: Todo): Followed {
    const move = names ? { ...m, undone: { ...names, isSame: names.text === text } } : m
    return isBasePath(path) ? followBase(text, move) : followNote(text, move)
}

/** Has the kept moves know their files by the names these have after another move. */
function renameInDone(root: string, at: (path: string) => string): void {
    for (const d of done) {
        if (d.root !== root) continue
        d.texts = new Map([...d.texts].map(([path, v]) => [at(path), v]))
        d.names = new Map([...d.names].map(([path, v]) => [at(path), v]))
    }
}

/** Every note and base that holds a link, with its text. */
async function linkTexts(fa: FileAccess, root: string): Promise<{ path: string; text: string }[]> {
    const bases = await mapWithConcurrency(await fa.listBases(root), 32, async path => ({
        path,
        text: await fa.readNote(root, path).catch(() => ''),
    }))
    return [...(await allNotes(fa, root)), ...bases].filter(n => n.text.includes('[['))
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
            await followAll(fa, root, from, trimmed(toRel), files, closed, opts, links)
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

async function followAll(
    fa: FileAccess,
    root: string,
    from: string,
    toRel: string,
    files: string[],
    closed: Set<string>,
    opts: MoveLinksOpts,
    out: MovedLinks,
): Promise<void> {
    const now = await fa.listFiles(root)
    const to = spelled(toRel, now)
    const at = movedPath(from, to)
    const wasAt = new Map(files.map(f => [at(f), f]))
    const undone = takeDone(root, from, to)
    renameInDone(root, at)
    const all: Move = {
        before: linkPlaces(files),
        after: linkPlaces(now),
        moved: dirAware(at),
        hidden: opts.skip && hiddenFrom(opts.skip, at, files, closed),
    }

    const record: Done = { root, from, to, texts: new Map(), names: new Map(), size: 0 }
    const todo: Todo[] = []
    for (const { path, text } of await linkTexts(fa, root)) {
        const was = wasAt.get(path) ?? path
        if (all.hidden?.(was) || opts.skip?.(path)) continue
        const one: Todo = { path, m: all, names: undone?.names.get(was), back: undone?.texts.get(was) }
        const f = followed(text, one)
        if (f.kept.length) {
            record.names.set(path, { kept: new Set(f.kept), written: new Set(f.written), text: f.text })
            record.size += f.text.length
        }
        if (one.back || f.links > 0) todo.push(one)
        else if (f.left > 0) out.left.push(path)
    }
    if (todo.length) {
        const write = () =>
            mapWithConcurrency(todo, WRITES_AT_ONCE, async one => {
                const { path } = one
                try {
                    const change = await holdNote(root, path, () => rewrite(fa, root, one, opts.skip))
                    if (change.left > 0) out.left.push(path)
                    if (change.after === change.before) return
                    out.notes.push(path)
                    const names = record.names.get(path)
                    if (names) names.text = change.after
                    record.texts.set(path, { before: change.before, after: change.after })
                    record.size += change.before.length + change.after.length
                } catch (e) {
                    console.error(`[move] the links in ${path} could not be changed`, e)
                    out.left.push(path)
                }
            })
        await (opts.around ? opts.around(todo.map(t => t.path), write) : write())
    }
    out.notes.sort()
    out.left.sort()
    if (record.texts.size > 0 || record.names.size > 0) remember(record)
}

/** How often a file that another program writes at the same moment is read again. */
const TRIES = 3

/** Runs under the file's hold. */
async function rewrite(fa: FileAccess, root: string, one: Todo, skip?: (path: string) => boolean) {
    const { path, back } = one
    let change = { before: '', after: '', left: 0 }
    const next = (bytes: Uint8Array): Uint8Array | null => {
        const text = decodeText(bytes)
        if (skip?.(path)) throw new AppError('EINVAL', 'the file was replaced', 409)
        // the words of before the move, while nobody wrote since
        const isBack = back?.after === text && canGoBack(back, one)
        const f = isBack ? { text: back.before, left: 0 } : followed(text, one)
        change = { before: text, after: f.text, left: f.left }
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

const targets = (text: string) =>
    [...text.matchAll(/(!?)\[\[([^\]\n]+?)\]\]/g)].map(l => ({ target: splitWikilinkInner(l[2]!).target, embed: l[1] === '!' }))

/** Whether each link of the text of before the move leads, now that it is taken back, to where the changed one led. */
function canGoBack({ before, after }: { before: string; after: string }, { m, names }: Todo): boolean {
    const was = targets(before)
    const now = targets(after)
    return was.length === now.length && now.every(({ target, embed }, i) => {
        const old = was[i]!.target
        if (target === old && names?.kept.has(target)) return true
        const place = m.before.find(target, embed)
        const next = m.after.find(old, embed)
        if (!place || !next) return target === old && !place && !next
        return next.path === m.moved(place.path) && (next.sure || target === old)
    })
}

/** `at` for a place: a folder's ends in `/`. */
const dirAware = (at: (path: string) => string) => (path: string) => (path.endsWith('/') ? `${at(path.slice(0, -1))}/` : at(path))
