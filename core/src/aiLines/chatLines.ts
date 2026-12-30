// core/src/aiLines/chatLines.ts
// Marks what a chat wrote in notes with its own tools (its `bismuth` commands mark what they write themselves). A file
// tool names its note, and says what it changed: the text before it is worked out from that, since the call's frame can
// arrive when the tool has already written, and other work on the note can come between. A shell names nothing: what the
// app last knew of every note stands in for the text before, and the notes that changed while it ran are the chat's, but
// for one the person saved meanwhile. A call that failed or was refused marks nothing. An agent in a terminal tab has its
// tools tell the same (the relay plugin's hook, routes/relay.ts).
import { existsSync, lstatSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { mapWithConcurrency } from '../concurrency'
import { listMarkdown } from '../files'
import { findVaultRoot } from '../findVaultRoot'
import { parsedTexts } from '../parsedNotes'
import { buildDenyPaths, findDeniedEntry } from '../visibility'
import { bringsOthersText, copyOf, linksMoved, tellingLines } from './othersText'
import { isMarkable, noteAiChange, onPersonSave } from './store'

const log = (e: unknown) => console.error(`[ai-lines] chat: ${e instanceof Error ? e.message : String(e)}`)

/** More notes than this in one call is a bulk change, not something the chat wrote. */
const MAX_NOTES = 50
/** Notes read to find the one that a new note is a copy of. */
const MAX_READ = 500

const text = (file: string): string => (existsSync(file) ? readPlainSync(file).replace(/^\uFEFF/, '') : '')

const str = (rec: Record<string, unknown>, ...keys: string[]): string | undefined =>
    keys.map(k => rec[k]).find((v): v is string => typeof v === 'string')

type Edit = { from: string; to: string; isAll: boolean }

/** The edits that `input` asks for, or undefined for a call that names none. */
function editsOf(input: unknown): Edit[] | undefined {
    if (typeof input !== 'object' || input === null) return undefined
    const rec = input as Record<string, unknown>
    const all = (Array.isArray(rec.edits) ? rec.edits : [rec]).filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
    const edits = all.map(e => ({
        from: str(e, 'old_string', 'oldString', 'old_text', 'oldText'),
        to: str(e, 'new_string', 'newString', 'new_text', 'newText'),
        isAll: e.replace_all === true || e.replaceAll === true,
    }))
    return edits.length > 0 && edits[0]!.from !== undefined ? edits.map(e => ({ from: e.from ?? '', to: e.to ?? '', isAll: e.isAll })) : undefined
}

/** `was` with the edits made, or undefined when one does not fit. */
function edited(edits: readonly Edit[], was: string): string | undefined {
    let now: string | undefined = was
    for (const { from, to, isAll } of edits) {
        if (now === undefined || (from === '' ? now !== '' : !now.includes(from))) return undefined
        now = isAll && from !== '' ? now.split(from).join(to) : now.replace(from, () => to)
    }
    return now
}

/** What a note read before `edits`, given that it reads `now`. One of the texts `known` that the edits make `now` is it. When
 *  none is, as when the person wrote on meanwhile, the edits are taken back, and `now` itself is the answer where that can
 *  be done in more than one way: then nothing is marked, not a line of the person's. */
export function beforeEdits(edits: readonly Edit[], now: string, known: readonly (string | undefined)[]): string {
    const same = known.find(was => was !== undefined && edited(edits, was) === now)
    if (same !== undefined) return same
    let was = now
    for (const { from, to, isAll } of [...edits].reverse()) {
        if (to === '' || from === to) continue
        if (isAll || was.split(to).length !== 2) return now
        was = was.replace(to, () => from)
    }
    return was
}

/** The shell command in `input`, or ''. */
function commandOf(input: unknown): string {
    const command = (input as { command?: unknown } | null | undefined)?.command
    return Array.isArray(command) ? command.join(' ') : typeof command === 'string' ? command : ''
}
/** Commands that put a file elsewhere as it was, also from a folder that is not of notes, such as the trash. */
const MOVES = /\b(mv|cp|install|ditto|ln)\b/

const wholeOf = (input: unknown): string | undefined => (typeof input === 'object' && input !== null ? str(input as Record<string, unknown>, 'content') : undefined)

/** Watches a tool call of a chat in the folder `cwd` that begins now. `rel` is the file it names, '' for none. Call the
 *  result when it ends, with whether the tool said it worked; it resolves once what the call wrote is marked. */
export function watchChatWrites(cwd: string, rel: string, input: unknown): (isOk: boolean) => Promise<void> {
    const vault = findVaultRoot(cwd)
    // a chat in a folder of the vault names its files from there: what it writes is found as a shell's is
    if (!vault || (rel !== '' && vault === cwd && !isMarkable(rel))) return async () => {}
    const one = rel !== '' && vault === cwd ? rel : undefined
    if (one === undefined && bringsOthersText(commandOf(input))) return async () => {}
    const start = Date.now()
    const saved = new Set<string>()
    const stop = onPersonSave((v, note) => v === vault && saved.add(note))
    const known = parsedTexts(vault)
    // which notes are there already: one that is, and whose text is not known, is left alone
    const there = one === undefined ? listMarkdown(vault).then(all => new Set(all), () => undefined) : undefined
    let seen: string | undefined
    try {
        if (one !== undefined) seen = text(join(vault, one))
    } catch (e) {
        log(e)
    }
    let isDone = false
    return async isOk => {
        if (isDone) return
        isDone = true
        try {
            if (!isOk) return
            if (one !== undefined) await markNamed(vault, one, input, seen, known, saved.has(one))
            else await markChanged(vault, start, saved, known, await there, MOVES.test(commandOf(input)))
        } catch (e) {
            log(e)
        } finally {
            stop()
        }
    }
}

const isPlainFile = (file: string): boolean => lstatSync(file, { throwIfNoEntry: false })?.isFile() === true

/** The note a file tool named. `seen`: its text when the call was heard of, which can be after it was made. */
async function markNamed(vault: string, note: string, input: unknown, seen: string | undefined, known: ReadonlyMap<string, string>, isSaved: boolean): Promise<void> {
    const file = join(vault, note)
    if (!isPlainFile(file)) return
    const now = text(file)
    const edits = editsOf(input)
    if (edits) {
        noteAiChange(vault, note, beforeEdits(edits, now, [seen, known.get(note)]), now, { by: 'chat' })
        return
    }
    if (seen === undefined || isSaved) return
    const after = wholeOf(input)?.replace(/^\uFEFF/, '') ?? now
    // the write was made already when it was heard of
    const was = seen === after && after !== '' ? known.get(note) : seen
    if (was !== '') return noteAiChange(vault, note, was ?? after, after, { by: 'chat' }, now)
    await markNew(vault, note, after, known, 'chat')
}

/** The note `note`, empty or not there before, was made to read `after`: what it copied from another note is not `by`'s. */
async function markNew(vault: string, note: string, after: string, known: ReadonlyMap<string, string>, by: 'chat' | 'ai'): Promise<void> {
    const file = join(vault, note)
    const hidden = await buildDenyPaths(vault, 'chat')
    // an agent in a terminal tab is the person's own program: it can write in a hidden folder
    const isHidden = findDeniedEntry(hidden, file) !== undefined
    if (by === 'chat' && isHidden) return
    // One saved a moment ago is not among those the app keeps. A hidden one counts only for a note that is hidden too: the
    // marks of another would tell an agent whether it guessed the words.
    const texts = await textsOf(vault, new Set(await listMarkdown(vault)), known, path => !isHidden && findDeniedEntry(hidden, join(vault, path)) !== undefined)
    if (!texts) return
    const from = copiedFrom(note, after, texts, () => false)
    if (isPlainFile(file)) noteAiChange(vault, note, from?.text ?? '', after, { by }, text(file))
}

/** Marks what an agent wrote in the note `note` with a file tool of its own, in a terminal tab. `done` is what its tool said it
 *  did (Claude Code's `tool_response`), which holds the file's text before. Where it does not say that, nothing is marked. */
export async function markToolWrite(vault: string, note: string, done: Record<string, unknown>): Promise<void> {
    // the person changed what they were shown before they accepted it: which words are theirs is not said
    if (done.userModified === true || !isMarkable(note) || !isPlainFile(join(vault, note))) return
    const edits = editsOf(done)
    const isNew = done.originalFile === null && (edits ? edits[0]!.from === '' : done.type === 'create')
    const was = isNew ? '' : str(done, 'originalFile')?.replace(/^\uFEFF/, '')
    const after = was === undefined ? undefined : edits ? edited(edits, was) : wholeOf(done)?.replace(/^\uFEFF/, '')
    if (was === undefined || after === undefined) return
    if (was === '') await markNew(vault, note, after, parsedTexts(vault), 'ai')
    else noteAiChange(vault, note, was, after, { by: 'ai' }, text(join(vault, note)))
}

/** The note among `known` that the note `note`, new with the text `now`, is a copy of. */
function copiedFrom(note: string, now: string, known: ReadonlyMap<string, string>, isGone: (path: string) => boolean): { path: string; text: string } | undefined {
    const lines = tellingLines(now)
    const like = [...known].filter(([path, was]) => path !== note && lines.some(l => was.includes(l)))
    return copyOf(note, now, like.map(([path, was]) => ({ path, text: was })), isGone)
}

/** The texts of the notes that were there, those the app keeps no text of read now, but for hidden ones. Undefined when
 *  those are too many to read. */
async function textsOf(vault: string, there: ReadonlySet<string>, known: ReadonlyMap<string, string>, isHidden: (note: string) => boolean): Promise<ReadonlyMap<string, string> | undefined> {
    const out = new Map([...known].filter(([note]) => !isHidden(note)))
    const others = [...there].filter(note => !known.has(note) && !isHidden(note))
    if (others.length > MAX_READ) return undefined
    for (const note of others) if (isPlainFile(join(vault, note))) out.set(note, text(join(vault, note)))
    return out
}

/** The notes that changed since `start`, while a tool ran that named none. */
async function markChanged(vault: string, start: number, saved: ReadonlySet<string>, known: ReadonlyMap<string, string>, there: ReadonlySet<string> | undefined, isMove: boolean): Promise<void> {
    if (!there) return
    const changed: string[] = []
    const all = await listMarkdown(vault)
    await mapWithConcurrency(all, 32, async note => {
        if (saved.has(note) || !isMarkable(note) || (there.has(note) && !known.has(note))) return
        const at = await stat(join(vault, note)).catch(() => undefined)
        // a renamed file keeps its time
        if (at && (at.mtimeMs >= start || !there.has(note)) && isPlainFile(join(vault, note))) changed.push(note)
    })
    if (changed.length === 0 || changed.length > MAX_NOTES) return
    // a chat cannot have written a note that is hidden from it; when that cannot be told, this throws
    const hidden = await buildDenyPaths(vault, 'chat')
    const left = new Set(all)
    const isGone = (n: string) => !left.has(n)
    const added = changed.filter(n => !there.has(n) && !findDeniedEntry(hidden, join(vault, n)))
    const texts = added.length > 0 ? await textsOf(vault, there, known, n => findDeniedEntry(hidden, join(vault, n)) !== undefined) : known
    if (!texts) return
    const from = new Map<string, { path: string; text: string } | undefined>()
    for (const note of added) {
        from.set(note, copiedFrom(note, text(join(vault, note)), texts, isGone))
        await new Promise(res => setImmediate(res))
    }
    // what a new note was is not known when the command moved files, or a note went whose text the app did not have
    const isUnknown = isMove || [...there].some(n => isGone(n) && !known.has(n))
    const moves = [...from].flatMap(([to, was]) => (was && isGone(was.path) ? [{ from: was.path, to }] : []))
    for (const note of changed) {
        const file = join(vault, note)
        if (saved.has(note) || findDeniedEntry(hidden, file)) continue
        if (isUnknown && !there.has(note) && !from.get(note)) continue
        const now = text(file)
        const before = there.has(note) ? known.get(note)! : (from.get(note)?.text ?? '')
        noteAiChange(vault, note, linksMoved(before.replace(/^\uFEFF/, ''), now, moves), now, { by: 'chat' })
    }
}
