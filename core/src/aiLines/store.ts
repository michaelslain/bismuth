// core/src/aiLines/store.ts
// Keeps, for each note that an AI wrote in, which of its parts are the AI's (spans.ts), in `.daemon/state/ai-lines/<a hash of
// the note's path>.json`. Every write of a note goes through `noteWrote`: one by an agent marks what is new, one by the
// person carries the marks along. A daemon run and a chat say afterwards what their own file tools changed.
//
// Nothing here ever makes a save, a move or a run fail: what cannot be kept is logged, and lines go unmarked.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { replaceHere } from '../atomicWrite'
import { atChecked, makeFolderFor } from '../checkedWrite'
import { inDaemonFolder, isDaemonFolder } from '../daemonFolders'
import { foldPath, normalizeWritePath } from '../daemonRuns/userWrites'
import { mayWriteAt, worksForAgent } from '../outsideWrite'
import { standIn } from '../standIn'
import { leadsTo } from '../visibility'
import { AI_LINES_DIR } from './place'
import { advance, clearLines, parseLedger, type AiSource, type Ledger } from './spans'

/** A source without its time, which is when it is written down. */
export type AiWriter = Omit<AiSource, 'at'>

const writers = new AsyncLocalStorage<AiWriter>()

/** Runs `work`, whose writes of notes are `writer`'s: a request of an agent to the server. */
export const writingAs = <T>(writer: AiWriter, work: () => T): T => writers.run(writer, work)

/** Who writes now, when that is not the person. */
export const aiWriter = (): AiWriter | undefined => writers.getStore() ?? (worksForAgent() ? { by: 'ai' } : undefined)

/** Whether marks are kept for the note at `rel`: not for the daemon's own files. */
export const isMarkable = (rel: string): boolean => /\.md$/i.test(rel) && !/^\.(daemon|git)\//i.test(normalizeWritePath(rel))

/** One name for a note, whatever the letter case it was named in. */
const nameOf = (rel: string): string => `${createHash('sha256').update(foldPath(rel)).digest('hex').slice(0, 32)}.json`

/** Where the marks of a vault really are, for work that goes on while a script may lead `.daemon` elsewhere. */
export type MarksPlace = { vault: string; real: string }

const held = new AsyncLocalStorage<MarksPlace>()

/** The place of the marks now, or undefined where the daemon may not write there. */
export function marksPlace(vault: string): MarksPlace | undefined {
    const real = leadsTo(join(vault, AI_LINES_DIR))
    return isDaemonFolder(vault, real) ? { vault, real } : undefined
}

/** Runs `work`, whose marks of the notes of that vault are kept at `place`, wherever `.daemon` leads by then. */
export const markingAt = <T>(place: MarksPlace, work: () => T): T => held.run(place, work)

const heldFor = (vault: string): string | undefined => (held.getStore()?.vault === vault ? held.getStore()!.real : undefined)
const dirOf = (vault: string): string => heldFor(vault) ?? join(vault, AI_LINES_DIR)
const fileOf = (vault: string, rel: string): string => join(dirOf(vault), nameOf(rel))

const log = (what: string, e: unknown) => {
    // an agent's sandbox closes the folder in a vault that hides something: the app then marks what the agent did
    if (worksForAgent() && ['EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException)?.code ?? '')) return
    console.error(`[ai-lines] ${what}: ${e instanceof Error ? e.message : String(e)}`)
}

/** A ledger larger than this is not one that Bismuth wrote for a note a person reads. */
const MAX_BYTES = 16_000_000

export const hasLedger = (vault: string, rel: string): boolean => existsSync(fileOf(vault, rel))

/** Null for a note with no marks. Throws when the ledger is there and cannot be read, as in an agent's sandbox: what is
 *  not known is never written over. */
export function readLedger(vault: string, rel: string): Ledger | null {
    const file = fileOf(vault, rel)
    const at = lstatSync(file, { throwIfNoEntry: false })
    return at && at.size <= MAX_BYTES ? parseLedger(readPlainSync(file)) : null
}

/** Has `work` change the ledger `name`, standing in their folder, when the daemon may write there. */
function inLedgers(vault: string, name: string, work: (at: string) => void): void {
    const file = join(dirOf(vault), name)
    if (!mayWriteAt(file)) return
    const real = heldFor(vault)
    if (real !== undefined) {
        // it may be written in as it was judged when it was held, and nothing is made behind a link put on the way since
        if (leadsTo(real) !== real) return
        makeFolderFor(file, { own: true })
        standIn(real, at => (at === real ? { result: work(name) } : undefined))
        return
    }
    makeFolderFor(file, { own: true })
    atChecked(file, { own: true, replaces: true }, (at, stands) => inDaemonFolder(vault, stands ? '.' : dirname(at), () => work(basename(at))))
}

function keep(vault: string, rel: string, ledger: Ledger | null): void {
    if (!ledger && !existsSync(fileOf(vault, rel))) return
    inLedgers(vault, nameOf(rel), at => (ledger ? replaceHere(at, JSON.stringify(ledger)) : rmSync(at, { force: true })))
}

/** Calls of {@link onPersonSave}. */
const listeners = new Set<(vault: string, rel: string) => void>()

/** Tells of each note this process saved for the person. Returns what ends that. */
export function onPersonSave(tell: (vault: string, rel: string) => void): () => void {
    listeners.add(tell)
    return () => void listeners.delete(tell)
}

/** What this process last wrote in a ledger for a save of the person's: the app that made the save knows its marks. */
const ownSaves = new Map<string, { at: number; text: string | null }>()
const OWN_ECHO_MS = 3_000

/** Whether the change of the ledger at `path` that the watcher saw is a save of the person's own. */
export function isOwnLedgerSave(vault: string, path: string): boolean {
    const file = join(vault, path)
    const own = ownSaves.get(file)
    if (!own || Date.now() - own.at >= OWN_ECHO_MS) return false
    try {
        return (existsSync(file) ? readPlainSync(file) : null) === own.text
    } catch {
        return false
    }
}

function change(vault: string, rel: string, before: string, after: string, writer: AiWriter | undefined, now?: string): void {
    try {
        const was = readLedger(vault, rel)
        if (!was && !writer) return
        const ai = writer ? { ...writer, at: new Date().toISOString() } : null
        const next = advance(was, before, after, ai, now)
        if (JSON.stringify(next) === JSON.stringify(was)) return
        const file = fileOf(vault, rel)
        if (writer) ownSaves.delete(file)
        else ownSaves.set(file, { at: Date.now(), text: next && JSON.stringify(next) })
        if (ownSaves.size > 100) for (const [f, { at }] of ownSaves) if (Date.now() - at >= OWN_ECHO_MS) ownSaves.delete(f)
        keep(vault, rel, next)
    } catch (e) {
        log('write', e)
    }
}

/** Whether the folder of `file` holds one of its name in other letter case: they share a ledger. */
const hasOtherCase = (file: string): boolean =>
    existsSync(dirname(file)) && readdirSync(dirname(file)).some(n => foldPath(n) === foldPath(basename(file)))

/** What a write of the note `rel` needs to know first: its text, where marks are kept or are about to be. */
export function beforeWrite(vault: string, rel: string): string | undefined {
    if (!isMarkable(rel)) return undefined
    try {
        const file = join(vault, rel)
        // marks left by a note of this name that something else deleted are not of the new one
        if (!existsSync(file)) {
            if (hasLedger(vault, rel) && !hasOtherCase(file)) keep(vault, rel, null)
        } else if (aiWriter() || existsSync(fileOf(vault, rel))) return readPlainSync(file).replace(/^\uFEFF/, '')
        return aiWriter() ? '' : undefined
    } catch {
        return undefined
    }
}

/** The note `rel`, which read `before` ({@link beforeWrite}), was just made `after` by whoever writes now. */
export function noteWrote(vault: string, rel: string, before: string | undefined, after: string): void {
    const writer = aiWriter()
    if (!writer) for (const tell of listeners) tell(vault, rel)
    if (before === undefined || before === after) return
    change(vault, rel, before, after.replace(/^\uFEFF/, ''), writer)
}

/** The links in the note `rel` were made to follow a rename. They are whose they were, whoever renamed. */
export function noteLinksFollowed(vault: string, rel: string, before: string, after: string): void {
    for (const tell of listeners) tell(vault, rel)
    if (isMarkable(rel) && before !== after) change(vault, rel, before.replace(/^\uFEFF/, ''), after.replace(/^\uFEFF/, ''), undefined)
}

/** `writer` made the note `rel` read `after` where it read `before`, by a tool that Bismuth did not run. It reads `now`. */
export function noteAiChange(vault: string, rel: string, before: string, after: string, writer: AiWriter, now = after): void {
    if (before !== after && isMarkable(rel)) change(vault, rel, before, after, writer, now)
}

/** The lines `lines` of the note `rel`, counted from 1 in its text `text`, or all of them, are marked no more. */
export function clearAiLines(vault: string, rel: string, text: string, lines?: readonly number[]): void {
    const was = readLedger(vault, rel)
    if (!was) return
    ownSaves.delete(fileOf(vault, rel))
    const file = join(vault, rel)
    // the text can be ahead of the file: what the person typed since is a save that is still to come
    const now = existsSync(file) ? advance(was, readPlainSync(file).replace(/^\uFEFF/, ''), text, null) : was
    keep(vault, rel, clearLines(now, text, lines))
}

/** The notes in the folder `rel`, by their names in it. */
function notesIn(vault: string, rel: string): string[] {
    return readdirSync(join(vault, rel), { withFileTypes: true }).flatMap(e => {
        if (e.isDirectory()) return e.name === '.git' ? [] : notesIn(vault, `${rel}/${e.name}`).map(n => `${e.name}/${n}`)
        return e.isFile() && /\.md$/i.test(e.name) ? [e.name] : []
    })
}

/** The marks of the note or folder `from`, which is at `to` now, go along. */
export function moveLedgers(vault: string, from: string, to: string): void {
    try {
        if (!existsSync(dirOf(vault))) return
        // a file of any kind: a note that is a text file for a while keeps its marks
        const notes = isFolder(vault, to) ? notesIn(vault, to).map(n => `/${n}`) : ['']
        const pairs = notes.map(n => [nameOf(from + n), nameOf(to + n)] as const).filter(([a, b]) => a !== b)
        for (const [was, is] of pairs) {
            const has = existsSync(join(dirOf(vault), was))
            if (!has && !existsSync(join(dirOf(vault), is))) continue
            // without one of its own, the marks at the new name are of a note that was there before
            inLedgers(vault, is, at => (has ? renameSync(was, at) : rmSync(at, { force: true })))
        }
    } catch (e) {
        log('move', e)
    }
}

/** Not a link to one: what is behind it did not move. */
const isFolder = (vault: string, rel: string): boolean => lstatSync(join(vault, rel), { throwIfNoEntry: false })?.isDirectory() === true
