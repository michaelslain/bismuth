// core/src/definitionNotes.ts
// What the person last saved in each cron and process file, and what they let an agent save in a process file. A cron run
// that ends has its own cron and every process put back as it found them (daemon/src/daemon/definitionGuard.ts), and what
// is noted here since it began is not undone. It is kept in the machine's daemon folder and not in the vault, where a
// script of that run could add a note of its own.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome } from './bismuthHome'
import { parseJsonObj } from './daemonState'
import { toPosix } from './posixPath'
import { leadsTo, normalizeForCompare } from './visibility'

/** A setting that was set to `value`, or taken away where there is none. */
export type SetKey = { key: string; value?: unknown }

/** One thing the person did to a definition at `at`, which made it `text`: the whole file, one character for each byte, and
 *  null for one that was deleted. With `from` they saw a part of it: it was made of a text with one of these hashes, and
 *  counts only where that was theirs too, since a script may have changed the rest. Of a text that was not, the settings in
 *  `keys` still count, which are all that they changed then. With `movedFrom`, vault-relative, they gave the process that
 *  had this path a new name, and it was made of what that one held: of a text that was not theirs only the name counts.
 *  `takenFrom` says the same of a cron, and of either one that came from outside its folder, such as the trash; a daemon of an
 *  earlier version knows nothing of it and takes the text for theirs. `fileAt`: when the file in the trash was last changed or
 *  moved, by the disk. `link`: what was moved is a link, which holds this. `isMovedAway`: it did not go, but is at `movedTo`,
 *  vault-relative, which may be in the trash, and `left` is the hash of what it held then. */
export type DefinitionChange = { id: string; at: number; text: string | null; from?: string[]; keys?: SetKey[]; movedFrom?: string; takenFrom?: string; fileAt?: number; link?: string; isMovedAway?: boolean; movedTo?: string; left?: string }

/** `path` is vault-relative. The changes are in the order they were made, from the last that says what the whole file is. */
export type DefinitionNote = { path: string; changes: DefinitionChange[] }

/** How many changes of a definition are kept apart. Before those, one stands for all. */
const KEPT = 50
/** How many texts that one may have been made of. */
const KEPT_FROM = 500

const DEFINITION = /^\.daemon\/(crons|processes)\/[^/]+\.md$/
/** Whether `path`, vault-relative, is in the trash. */
export const isTrashed = (path: string): boolean => path.startsWith('.trash/')
const PROCESS = /^\.daemon\/processes\/[^/]+\.md$/

/** What tells that the definition `to` was at `from`. */
const originOf = (from: string, to: string): Pick<DefinitionChange, 'movedFrom' | 'takenFrom'> => (PROCESS.test(from) && PROCESS.test(to) ? { movedFrom: from } : { takenFrom: from })

/** `given`, vault-relative, by the name that the daemon knows a definition by: a `.daemon`, or a folder in it, that is a link
 *  to a folder of the vault has its files by another path too. Undefined for any other file, and for one behind a link: a
 *  script can have led the folder of a note to the definitions while the person saved it. */
function definitionPath(vault: string, given: string): string | undefined {
    const path = toPosix(given)
    if (DEFINITION.test(path)) return path
    if (!path.endsWith('.md')) return undefined
    try {
        const folder = normalizeForCompare(leadsTo(dirname(resolve(vault, path))))
        if (folder !== normalizeForCompare(join(leadsTo(vault), dirname(path)))) return undefined
        const dir = ['.daemon/crons', '.daemon/processes'].find(d => normalizeForCompare(leadsTo(join(vault, d))) === folder)
        return dir && `${dir}/${basename(path)}`
    } catch {
        return undefined
    }
}

/** The folder of the notes, in the machine's daemon folder `top`. */
export const definitionNotesDir = (top = process.env.BISMUTH_DAEMON_DIR || bismuthHome('daemon')): string => join(top, 'definition-notes')

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32)
const folderOf = (vault: string, top?: string) => join(definitionNotesDir(top), hash(normalizeForCompare(leadsTo(vault))))

/** Undefined for what is no plain file: a link there may lead to any file of the person's. */
function textAt(path: string): string | null | undefined {
    const at = lstatSync(path, { throwIfNoEntry: false })
    if (at === undefined) return null
    if (!at.isFile()) return undefined
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
        return fstatSync(fd).isFile() ? readFileSync(fd, 'latin1') : undefined
    } finally {
        closeSync(fd)
    }
}

const fileOf = (dir: string, path: string) => join(dir, `${hash(path)}.json`)

/** `a` and then `b` as one change, where `b` was made of what `a` left. Else one of them: `a` where that is a whole text,
 *  which stands by itself. */
function joined(a: DefinitionChange, b: DefinitionChange): DefinitionChange {
    // it was deleted: what was before is over
    if (b.from === undefined) return b
    if (!b.from?.includes(textHash(a.text))) return a.from === undefined ? a : b
    const { keys: _, from: __, ...rest } = b
    return a.from === undefined ? rest : { ...rest, from: [...a.from, ...b.from].slice(-KEPT_FROM), ...(a.keys && b.keys && { keys: [...a.keys, ...b.keys] }) }
}

let lastAt = 0
/** The time of now, and always a later one than the last: what is noted within a millisecond keeps its order. */
const nextAt = (): number => (lastAt = Math.max(Date.now(), lastAt + 0.001))

const isOfMove = (c: DefinitionChange) => c.movedFrom !== undefined || c.takenFrom !== undefined || c.isMovedAway === true

/** `before` and then `next`. A whole text stands for all before it, but for those up to the last move: the changes
 *  of the other name rest on them, and what had this name before the move is known by that. */
function withNext(before: DefinitionChange[], next: DefinitionChange): DefinitionChange[] {
    const isWhole = next.from === undefined && !next.isMovedAway
    const changes = [...(isWhole ? before.slice(0, before.findLastIndex(isOfMove) + 1) : before), next]
    while (changes.length > KEPT) {
        const i = changes.findIndex((c, i) => i + 1 < changes.length && !isOfMove(c) && !isOfMove(changes[i + 1]!))
        if (i < 0) changes.shift()
        else changes.splice(i, 2, joined(changes[i]!, changes[i + 1]!))
    }
    return changes
}

/** Never throws: without the note, a run that ends puts back what it found and keeps a copy of this. */
function note(vault: string, given: string, change: () => Omit<DefinitionChange, 'id' | 'at'> | undefined, top?: string): void {
    const path = definitionPath(vault, given)
    if (path === undefined) return
    try {
        const dir = folderOf(vault, top)
        const made = change()
        if (made === undefined) return
        const changes = withNext(noteAt(fileOf(dir, path))?.changes ?? [], { id: randomUUID(), at: nextAt(), ...made })
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        writeFileAtomicSync(fileOf(dir, path), JSON.stringify({ path, changes } satisfies DefinitionNote), { mode: 0o600 })
    } catch (e) {
        console.error(`[crons] ${path} was saved, but a cron run that ends may undo that: ${e instanceof Error ? e.message : String(e)}`)
    }
}

const asBytes = (text: string) => Buffer.from(text, 'utf8').toString('latin1')

/** What {@link DefinitionChange} says it was made of, for a file that holds `text`, one character for each byte. */
export const textHash = (text: string | null | undefined): string => (typeof text === 'string' ? hash(text) : 'none')

/** Notes that `path` was saved with `text`, or deleted with null. `path` is vault-relative, and may be of any file: only
 *  cron and process files are noted. */
export const noteDefinition = (vault: string, path: string, text: string | null | Uint8Array, top?: string): void =>
    note(vault, path, () => ({ text: typeof text === 'string' ? asBytes(text) : text && Buffer.from(text).toString('latin1') }), top)

/** Notes that `path` was saved with `text`, made of `before`, of which the person saw a part. With `keys`, they changed
 *  these settings and nothing else. */
export const noteEdit = (vault: string, path: string, before: string, text: string, keys?: SetKey[], top?: string): void =>
    note(vault, path, () => (before === text && !keys ? undefined : { text: asBytes(text), from: [textHash(asBytes(before))], ...(keys && { keys }) }), top)

/** Notes those of `paths` as they are now, right after they were written, where the writer does not know the text. */
export function noteDefinitions(vault: string, paths: readonly string[], top?: string): void {
    for (const path of new Set(paths))
        note(
            vault,
            path,
            () => {
                const text = textAt(join(vault, path))
                return text === undefined ? undefined : { text }
            },
            top,
        )
}

/** What is moved: a file with this text, or a link that holds this. */
type Moved = ({ text: string } | { link: string }) & { fileAt?: number }

type OnWrite = {
    wrote: (was: string | null | undefined, text: string) => void
    /** It got this name, and was at `from`, an absolute path, before. */
    cameFrom: (from: string, what: Moved) => void
    /** It is at `to`, an absolute path, now, and held `text`. */
    wentAway: (to: string, text?: string) => void
    /** It was moved to or from here, and is neither a plain file nor a link: whose it is cannot be told, now or later. */
    isUnknown: () => void
}

/** What a request under way has told of each definition it writes, by the absolute path. */
const watched = new AsyncLocalStorage<Map<string, OnWrite>>()

const look = (path: string) => {
    try {
        return textAt(path)
    } catch {
        return undefined
    }
}

/** To be called right before the file at the absolute `path` is written, and what it returns right after, with its new
 *  text: a script may write the file too before the request is over, and that is not to be taken for the person's. */
export function writingDefinition(path: string): (text: string) => void {
    const on = watched.getStore()?.get(path)
    if (!on) return () => {}
    const was = look(path)
    return text => on.wrote(was, asBytes(text))
}

const linkAt = (path: string): string | undefined => {
    try {
        return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined
    } catch {
        return undefined
    }
}

/** A script can set every other time of a file. */
const changedAt = (path: string): number | undefined => {
    try {
        return lstatSync(path).ctimeMs
    } catch {
        return undefined
    }
}

/** To be called right before the file at the absolute `from` gets the name `to`, and what it returns right after: a move is
 *  over only once the links to the file have followed, and a cron run can end before that. */
export function movingDefinition(from: string, to: string): () => void {
    const [there, here] = [from, to].map(p => watched.getStore()?.get(p))
    if (!there && !here) return () => {}
    const text = look(from)
    const link = typeof text === 'string' ? undefined : linkAt(from)
    const fileAt = changedAt(from)
    return () => {
        if (typeof text !== 'string' && link === undefined) return [there, here].forEach(on => on?.isUnknown())
        here?.cameFrom(from, { ...(link === undefined ? { text: text as string } : { link }), fileAt })
        there?.wentAway(to, text ?? undefined)
    }
}

type NotingOptions<T> = {
    /** The settings of a path where the person changes nothing else. */
    keysOf?: (path: string) => SetKey[]
    /** Whether `run` failed though it did not throw. */
    isFailed?: (done: T) => boolean
    top?: string
}

/** Runs `run`, a request of the person's that writes `paths`, and notes what it writes of those that are definitions: each
 *  as made of what it took the place of. Once it is over, those that came or went without a write are noted too. */
export async function notingWrites<T>(vault: string, paths: readonly string[], run: () => Promise<T> | T, { keysOf, isFailed, top }: NotingOptions<T> = {}): Promise<T> {
    const all = [...new Set(paths)].filter(p => definitionPath(vault, p) !== undefined).map(path => ({ path, full: resolve(vault, path) }))
    // asked before the write too: a script can lead the folder elsewhere for a moment, to have a rename go unnoted or its text
    // count as a new file
    const names = new Map(paths.map(p => [resolve(vault, p), definitionPath(vault, p)]))
    const nameOf = (path: string) => names.get(resolve(vault, path)) ?? definitionPath(vault, path) ?? path
    const nameAt = (full: string) => nameOf(toPosix(relative(resolve(vault), full)))
    if (all.length === 0) return run()
    const add = (path: string, before: string | null, text: string | null) =>
        note(vault, nameOf(path), () => ({ text, ...(text !== null && { from: [textHash(before)], ...(keysOf && { keys: keysOf(path) }) }) }), top)
    const written = new Set<string>()
    const before = all.map(({ full }) => look(full))
    const onWrite = (path: string): OnWrite => ({
        wrote: (was, text) => {
            written.add(path)
            // what is no plain file, such as a link, is not told from one that is not there
            if (was !== undefined) add(path, was, text)
        },
        cameFrom: (from, what) => {
            written.add(path)
            const to = nameOf(path)
            const name = nameAt(from)
            const origin = { ...originOf(name, to), ...(isTrashed(name) && { fileAt: what.fileAt }) }
            // `none` is for a daemon of an earlier version, which takes it for a new file
            note(vault, to, () => ('text' in what ? { text: what.text, from: [textHash(what.text), 'none'], ...origin } : { text: null, link: what.link, ...origin }), top)
        },
        wentAway: (to, text) => {
            written.add(path)
            note(vault, nameOf(path), () => ({ text: null, isMovedAway: true, movedTo: nameAt(to), ...(text !== undefined && { left: textHash(text) }) }), top)
        },
        isUnknown: () => void written.add(path),
    })
    const done = await watched.run(new Map([...(watched.getStore() ?? []), ...all.map(({ path, full }) => [full, onWrite(path)] as const)]), run)
    if (isFailed?.(done)) return done
    all.forEach(({ path, full }, i) => {
        const [was, text] = [before[i], look(full)]
        if (written.has(path) || text === undefined || was === undefined) return
        // it was moved here or away, which is plain to see, whatever it held
        if ((text === null) !== (was === null)) add(path, was, text)
        // set to what it was still counts: a script may have been the one that set it
        else if (keysOf && text !== null) add(path, text, text)
    })
    return done
}

function noteAt(file: string): DefinitionNote | undefined {
    try {
        const { path, changes } = (parseJsonObj(readFileSync(file, 'utf8')) ?? {}) as Partial<DefinitionNote>
        if (typeof path !== 'string' || !DEFINITION.test(path) || !Array.isArray(changes)) return undefined
        return { path, changes: changes.filter(c => typeof c?.at === 'number' && (c.text === null || typeof c.text === 'string')) }
    } catch {
        return undefined
    }
}

/** The notes of `vault` with a change at `since` or later. */
export function definitionNotes(vault: string, since: number, top?: string): DefinitionNote[] {
    let dir: string
    let names: string[]
    try {
        dir = folderOf(vault, top)
        names = readdirSync(dir).filter(f => f.endsWith('.json'))
    } catch {
        return []
    }
    const isSince = ({ changes }: DefinitionNote) => changes.some(c => c.at >= since)
    return names.flatMap(name => noteAt(join(dir, name)) ?? []).filter(isSince)
}
