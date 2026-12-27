// core/src/linkFix/service.ts
// What accepting, undoing and suggesting a link fix does to the vault. Accept edits a saved note, so it
// re-reads the note, recomputes the problem, and writes only a result it has checked: the problem is
// gone from the new text and the frontmatter still parses to the same values except the links the fix
// changed. Anything else is a 409 and nothing is written. No static import of node:* or Bun (the iOS
// backend uses accept, undo and the base), and nothing here reaches the ai side (suggestService.ts).
import { AppError } from '../error'
import { getFileAccess, type FileAccess } from '../fileAccess'
import { holdNote } from '../noteWriteLock'
import { FRONTMATTER_REGEX, parseFrontmatterData } from '../frontmatter'
import { getParsedNotes } from '../parsedNotes'
import { mapWithConcurrency } from '../concurrency'
import { linkTargetFor } from '../linkTarget'
import { parseBaseFile } from '../bases/parse'
import { serializeBaseJsonl, baseNameOf } from '../bases/baseFile'
import { BASE_EXT } from '../bases/basePath'
import type { LinkFix, LinkProblem, LinkUndo } from './types'
import { findLinkProblems, linkProblemId, type LinkNote } from './problems'
import { relateNote, retargetLinks, unlinkLinks } from './rewrite'
import { LINKS_BASE_CONFIG } from './linksBaseConfig'

const conflict = (message: string) => new AppError('LINK_FIX_CONFLICT', message, 409)

const isNotePath = (p: string) => p.toLowerCase().endsWith('.md')
const noteIdOf = (path: string) => (isNotePath(path) ? path.slice(0, -3) : path)
const encode = (text: string) => new TextEncoder().encode(text)

/** A vault-relative path a link fix may write: plain segments, none starting with a dot. */
const writable = (path: string) =>
    !!path && !path.startsWith('/') && !path.includes('\\') && path.split('/').every(s => s !== '' && !s.startsWith('.'))

// Writers of one vault queue behind each other, so two accepts never interleave a read and a write.
const chains = new Map<string, Promise<unknown>>()
function serial<T>(root: string, run: () => Promise<T>): Promise<T> {
    const next = (chains.get(root) ?? Promise.resolve()).then(run, run)
    chains.set(root, next)
    const done = () => chains.get(root) === next && chains.delete(root)
    void next.then(done, done)
    return next
}

const NOT_UTF8 = 'the note is not plain UTF-8 text, so it was left alone'

/** The note's text, decoded strictly from its bytes with a leading BOM kept as U+FEFF. A note that
 *  is not plain UTF-8 (Latin-1, UTF-16, or anything that does not encode back to the same bytes, or
 *  that holds NUL characters, as BOM-less UTF-16 of ASCII text does) is a 409: saving it back would
 *  change bytes the fix never meant to touch. */
async function readText(fa: FileAccess, root: string, path: string): Promise<string> {
    if ((await fa.statNote(root, path)) === null) throw new AppError('ENOENT', 'note not found', 404)
    const bytes = await fa.readBinary(root, path)
    let text: string
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        throw conflict(NOT_UTF8)
    }
    if (text.includes('\0')) throw conflict(NOT_UTF8)
    const again = encode(text)
    if (again.length !== bytes.length || again.some((b, i) => b !== bytes[i])) throw conflict(NOT_UTF8)
    return text
}

/** Every note, as the problem finder reads it. A note that cannot be read is left out or read as
 *  empty; `unread`, when given, collects its path, so a caller can tell the scan was partial. */
export async function allNotes(fa: FileAccess, root: string, unread?: string[]): Promise<LinkNote[]> {
    const parsed = await getParsedNotes(root, await fa.listMarkdown(root), rel => unread?.push(rel))
    return mapWithConcurrency(parsed, 32, async p => ({
        path: p.rel,
        text: p.raw ?? (await fa.readNote(root, p.rel).catch(() => (unread?.push(p.rel), ''))),
        mtime: p.stat.mtimeMs,
    }))
}

type Place = { text: string; listed: string[]; allPaths: string[]; problem: LinkProblem; notes?: LinkNote[] }

/** The problem `id` on `path` as the note stands now; 409 when it is not there any more. A `hidden`
 *  path reads as one that is not there, as it does in the rows (rows.ts). */
async function problemNow(
    fa: FileAccess,
    root: string,
    path: string,
    id: string,
    hidden: (path: string) => boolean,
): Promise<Place> {
    if (!isNotePath(path) || !writable(path)) throw new AppError('EINVAL', 'not a note path', 400)
    const text = await readText(fa, root, path)
    const listed = await fa.listFiles(root)
    const allPaths = listed.filter(p => !hidden(p))
    const lonely = id === linkProblemId(path, '')
    const notes = lonely ? (await allNotes(fa, root)).filter(n => !hidden(n.path)) : [{ path, text, mtime: 0 }]
    const problem = findLinkProblems({ notes, allPaths }).find(p => p.id === id && p.path === path)
    if (!problem) throw conflict('the note changed: that problem is not there any more')
    return { text, listed, allPaths, problem, ...(lonely ? { notes } : {}) }
}

/** What goes between the brackets to reach `to`: a note by its shortest unique name, any other file by
 *  its name, or its whole path when another file shares the name. */
function linkNameFor(to: string, allPaths: string[]): string {
    if (isNotePath(to)) return linkTargetFor(to.slice(0, -3), allPaths.filter(isNotePath).map(noteIdOf))
    const name = to.slice(to.lastIndexOf('/') + 1)
    return allPaths.some(p => p !== to && p.slice(p.lastIndexOf('/') + 1) === name) ? to : name
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Whether `after` is `before` with `leaf` applied to every string: same shape, same other values. */
function sameExcept(before: unknown, after: unknown, leaf: (s: string) => string): boolean {
    if (typeof before === 'string') return typeof after === 'string' && after === leaf(before)
    if (Array.isArray(before))
        return Array.isArray(after) && after.length === before.length && before.every((b, i) => sameExcept(b, after[i], leaf))
    if (isRecord(before)) {
        if (!isRecord(after)) return false
        const keys = Object.keys(before)
        return keys.length === Object.keys(after).length && keys.every(k => k in after && sameExcept(before[k], after[k], leaf))
    }
    return Object.is(before, after)
}

const frontmatterOf = (text: string): { block: string; data: Record<string, unknown> | null } => {
    const m = (text.startsWith('\uFEFF') ? text.slice(1) : text).match(FRONTMATTER_REGEX)
    return m ? { block: m[0], data: parseFrontmatterData(m[1] ?? '') } : { block: '', data: {} }
}

/** The frontmatter of `after` holds the values of `before`, but for the links this fix changed. */
function frontmatterKept(before: string, after: string, fix: LinkFix, name: string, target: string): boolean {
    const b = frontmatterOf(before)
    const a = frontmatterOf(after)
    if (b.data === null || a.data === null) return b.block === a.block
    if (fix.kind === 'relate') {
        const { related: was, ...restBefore } = b.data
        const { related: now, ...restAfter } = a.data
        if (!sameExcept(restBefore, restAfter, s => s)) return false
        const have = was === undefined || was === null ? [] : Array.isArray(was) ? was : [was]
        return JSON.stringify(now) === JSON.stringify([...have, `[[${name}]]`])
    }
    if (fix.kind === 'retarget') return sameExcept(b.data, a.data, s => retargetLinks(s, target, name))
    if (fix.kind === 'unlink') return sameExcept(b.data, a.data, s => unlinkLinks(s, target))
    return sameExcept(b.data, a.data, s => s)
}

async function write(fa: FileAccess, root: string, path: string, text: string): Promise<void> {
    await fa.writeBinary(root, path, encode(text))
}

/** Make `path`, unless something is there. A link that leads to nothing counts as there, since a write would go
 *  through it. */
async function create(fa: FileAccess, root: string, path: string, text: string): Promise<boolean> {
    if ((await fa.statNote(root, path)) !== null) return false
    if (fa.createBinary) return fa.createBinary(root, path, encode(text))
    await write(fa, root, path, text)
    return true
}

/** Apply `fix` to problem `id` on the note `path`, as the note stands now. Returns what undoing it needs.
 *  `hidden` is what the caller may not see: the answer is the one a vault without those notes gives. */
export function acceptLinkFix(
    root: string,
    o: { id: string; path: string; fix: LinkFix; hidden?: (path: string) => boolean },
): Promise<{ undo: LinkUndo }> {
    return serial(root, async () => {
        const fa = await getFileAccess()
        const { id, path, fix } = o
        const { text, listed, allPaths, problem, notes } = await problemNow(fa, root, path, id, o.hidden ?? (() => false))
        const files = new Set(allPaths)
        if (fix.kind === 'leave') throw new AppError('EINVAL', 'there is nothing to fix', 400)
        if (fix.kind === 'relate' ? problem.kind !== 'lonely note' : problem.kind !== 'broken link')
            throw conflict(`that fix does not fit a ${problem.kind}`)

        if (fix.kind === 'create') {
            const want = isNotePath(problem.target) ? problem.target : `${problem.target}.md`
            if (fix.path !== want || !writable(want)) throw conflict('the note to make is not the one the link names')
            if (files.has(want) || (await fa.statNote(root, want)) !== null) throw conflict('that note already exists')
            const after = findLinkProblems({ notes: [{ path, text, mtime: 0 }], allPaths: [...allPaths, want] })
            if (after.some(p => p.id === id)) throw conflict('making that note would not fix the link')
            // Looked at and made under the note's hold, so a note a jot just made is not overwritten.
            await holdNote(root, want, async () => {
                if (!(await create(fa, root, want, ''))) throw conflict('that note already exists')
            })
            return { undo: { path: want, before: null, after: '' } }
        }

        let name: string
        let next: string
        try {
            if (fix.kind === 'unlink') {
                name = ''
                next = unlinkLinks(text, problem.target)
            } else {
                if (!files.has(fix.to) || fix.to === path) throw conflict('the note to point at is gone')
                // the whole list: a short name a hidden note shares would open that note for the owner
                name = linkNameFor(fix.to, listed)
                next = fix.kind === 'retarget' ? retargetLinks(text, problem.target, name) : relateNote(text, name)
            }
        } catch (e) {
            if (e instanceof AppError) throw e
            throw conflict(e instanceof Error ? e.message : 'the link cannot be rewritten')
        }
        if (next === text) throw conflict('the fix changes nothing')

        // Check the result before it is written.
        const replaced = (notes ?? [{ path, text, mtime: 0 }]).map(n => (n.path === path ? { ...n, text: next } : n))
        const left = findLinkProblems({ notes: replaced, allPaths })
        const stillThere = left.some(p => p.id === id)
        const unresolved = fix.kind === 'retarget' && left.some(p => p.path === path && p.target === name)
        if (stillThere || unresolved) throw conflict('the fixed note would still have the problem')
        if (!frontmatterKept(text, next, fix, name, problem.target))
            throw conflict('the fix would change the note\'s properties beyond the link')

        // The last look and the write are one hold, so a jot appended between them is not lost.
        await holdNote(root, path, async () => {
            if ((await readText(fa, root, path)) !== text) throw conflict('the note changed while the fix was prepared')
            await write(fa, root, path, next)
        })
        return { undo: { path, before: text, after: next } }
    })
}

/** Put an accepted fix back: the note's text as it was, or a created note moved to the trash. Only
 *  while the file still reads what the fix left; otherwise 409 and nothing changes. `trash` moves a
 *  created note to the trash (the HTTP server passes its own); without one the vault's is used. */
export function undoLinkFix(
    root: string,
    undo: LinkUndo,
    deps: { trash?: (root: string, path: string) => Promise<void> } = {},
): Promise<void> {
    return serial(root, async () => {
        const fa = await getFileAccess()
        const { path, before, after } = undo
        if (typeof path !== 'string' || typeof after !== 'string' || !(before === null || typeof before === 'string') || !writable(path))
            throw new AppError('EINVAL', 'not an undo', 400)
        // The look and the put-back are one hold, so a jot appended between them is not lost.
        await holdNote(root, path, async () => {
            let now: string
            try {
                now = await readText(fa, root, path)
            } catch (e) {
                if (e instanceof AppError && e.message === NOT_UTF8) throw e
                throw conflict('the note changed or is gone: nothing was undone')
            }
            if (now !== after) throw conflict('the note changed since the fix: nothing was undone')
            if (before === null) {
                const trash =
                    deps.trash ??
                    (async (r: string, p: string) => {
                        // held already: this hold's own delete
                        const { deleteHeldEntrySynced } = await import('../gcal/moveSynced')
                        await deleteHeldEntrySynced(r, p)
                    })
                await trash(root, path)
            } else await write(fa, root, path, before)
        })
    })
}

const LINKS_BASE_NAME = 'broken and lonely notes'

/** The vault's first `links` base, or a new one at the vault root. */
export async function linksBase(root: string): Promise<{ path: string; created: boolean }> {
    const fa = await getFileAccess()
    for (const path of (await fa.listBases(root)).sort()) {
        try {
            const { config } = parseBaseFile(await fa.readNote(root, path), { name: baseNameOf(path), path })
            if (config.source?.kind === 'links') return { path, created: false }
        } catch {
            // an unreadable base is not a links base
        }
    }
    const text = serializeBaseJsonl(LINKS_BASE_CONFIG, [])
    let path = `${LINKS_BASE_NAME}${BASE_EXT}`
    for (let n = 2; !(await create(fa, root, path, text)); n++) path = `${LINKS_BASE_NAME} ${n}${BASE_EXT}`
    return { path, created: true }
}
