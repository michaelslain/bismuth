// The `links` source's rows: one per problem, carrying the fix on offer. No static import of
// node:* or Bun (this runs in the iOS backend); the visibility helpers load on demand, and only
// when there is something to deny.
import { getFileAccess } from '../fileAccess'
import { getParsedNotes } from '../parsedNotes'
import { mapWithConcurrency } from '../concurrency'
import { baseOf, dirOf } from '../linkTarget'
import type { DenyEntry } from '../visibility'
import type { Row } from '../bases/types'
import type { LinkFix, LinkProblem, LinkSuggestion } from './types'
import { findLinkProblems, type LinkNote } from './problems'
import { loadLinkFixes } from './store'
import { namesAny } from './namesAny'

const noteIdOf = (path: string): string => (path.endsWith('.md') ? path.slice(0, -3) : path)

/** What a fix is called in a sentence: the note's basename, or its whole path when another note
 *  in `ids` shares the basename. `ids` are note paths or ids. */
function nameOf(path: string, ids: Iterable<string>): string {
    const id = noteIdOf(path)
    const base = baseOf(id)
    for (const other of ids) {
        const o = noteIdOf(other)
        if (o !== id && baseOf(o) === base) return id
    }
    return baseOf(path).replace(/\.md$/, '')
}

/** The one sentence a fix reads as in the `fix` column. */
export function fixText(fix: LinkFix, ids: Iterable<string>): string {
    const all = [...ids]
    switch (fix.kind) {
        case 'retarget':
            return `link to ${nameOf(fix.to, all)}`
        case 'create':
            return `make the note ${nameOf(fix.path, all)}`
        case 'unlink':
            return 'turn into plain text'
        case 'relate':
            return `relate to ${nameOf(fix.to, all)}`
        case 'leave':
            return 'leave as it is'
    }
}

/** A broken link whose note moved: exactly one note in `ids` carries the basename the link names. */
export function movedFix(problem: LinkProblem, ids: Iterable<string>): LinkSuggestion | undefined {
    if (problem.kind !== 'broken link') return undefined
    const base = baseOf(problem.target.replace(/\.md$/i, ''))
    let found: string | undefined
    for (const raw of ids) {
        const id = noteIdOf(raw)
        if (baseOf(id) !== base) continue
        if (found !== undefined) return undefined
        found = id
    }
    if (found === undefined || found === problem.target) return undefined
    const folder = dirOf(found)
    return {
        id: problem.id,
        fix: { kind: 'retarget', to: `${found}.md` },
        reason: `the note is in ${folder || 'the vault root'}`,
        by: 'bismuth',
    }
}

/**
 * Whether a fix can be offered for its problem. The rows show a stored fix only when this says so, and
 * suggestService saves an ai answer only when this says so: an answer saved but never shown would be
 * asked for again on every run. `denied` is what ai may not read; absent, no fix may name an existing note.
 */
export function fixChecker(
    allPaths: string[],
    denied: ((path: string) => boolean) | undefined,
): (problem: LinkProblem, fix: LinkFix) => boolean {
    const files = new Set(allPaths)
    const filesLower = new Set(allPaths.map(p => p.toLowerCase()))
    return (problem, fix) => {
        switch (fix.kind) {
            case 'retarget':
                return problem.kind === 'broken link' && !!denied && files.has(fix.to) && !denied(fix.to)
            case 'relate':
                return (
                    problem.kind === 'lonely note' &&
                    !!denied &&
                    fix.to !== problem.path &&
                    fix.to.endsWith('.md') &&
                    files.has(fix.to) &&
                    !denied(fix.to)
                )
            case 'create':
                return problem.kind === 'broken link' && !filesLower.has(fix.path.toLowerCase()) && !(denied?.(fix.path) ?? false)
            case 'unlink':
                return problem.kind === 'broken link'
            case 'leave':
                return true
        }
    }
}

/** Both channels' deny lists together: what no ai may read. Throws when visibility cannot be
 *  determined; the caller then withholds fixes that name a note. */
export async function aiDenyEntries(root: string): Promise<DenyEntry[]> {
    const { buildDenyPaths } = await import('../visibility')
    const [chat, daemon] = await Promise.all([buildDenyPaths(root, 'chat'), buildDenyPaths(root, 'daemon')])
    return [...chat, ...daemon]
}

/**
 * The rows of the `links` source. `deny` is what ai may not read (both channels); absent, a fix
 * naming another note is left off, and a stored suggestion is dropped when what it names is gone
 * or hidden. A reason is shown only when it names no hidden note; without `deny`, an ai-written
 * reason is not shown at all. The fix itself stays. A `hidden` path reads as one that is not there.
 */
export async function buildLinkRows(
    root: string,
    opts: { vaultRows: Row[]; deny?: DenyEntry[]; hidden?: (path: string) => boolean },
): Promise<Row[]> {
    const fa = await getFileAccess()
    const rowByPath = new Map(opts.vaultRows.map(r => [r.file.path, r] as const))
    const [parsed, listed, store] = await Promise.all([
        getParsedNotes(root, [...rowByPath.keys()]),
        fa.listFiles(root),
        loadLinkFixes(root),
    ])
    const allPaths = opts.hidden ? listed.filter(p => !opts.hidden!(p)) : listed
    const notes: LinkNote[] = await mapWithConcurrency(parsed, 32, async p => ({
        path: p.rel,
        text: p.raw ?? (await fa.readNote(root, p.rel).catch(() => '')),
        mtime: p.stat.mtimeMs,
    }))
    const problems = findLinkProblems({ notes, allPaths })
    if (problems.length === 0) return []

    let denied: ((path: string) => boolean) | undefined
    if (opts.deny) {
        const deny = opts.deny
        if (deny.length === 0) denied = () => false
        else {
            const { isDeniedPath } = await import('../visibility')
            denied = p => isDeniedPath(deny, p)
        }
    }
    const visibleIds = denied
        ? allPaths.filter(p => p.endsWith('.md') && !denied!(p)).map(noteIdOf)
        : undefined
    const noteIds = new Set(visibleIds)
    const nameIds = visibleIds ?? []

    const usable = fixChecker(allPaths, denied)
    // a reason saved before a note was hidden may still name it; stored words are checked now, not when saved
    const namesHidden = denied ? namesAny(listed.filter(denied)) : undefined
    const reasonOf = (sug: LinkSuggestion): string =>
        namesHidden ? (namesHidden(sug.reason) ? '' : sug.reason) : sug.by === 'ai' ? '' : sug.reason

    const rows: Row[] = []
    for (const problem of problems) {
        const row = rowByPath.get(problem.path)
        if (!row) continue
        const stored = store.suggestions.get(problem.id)
        let sug: LinkSuggestion | undefined = stored && usable(problem, stored.fix) ? stored : undefined
        if (!sug && denied) {
            const moved = movedFix(problem, noteIds)
            if (moved && usable(problem, moved.fix)) sug = moved
        }
        const ignored = store.ignored.has(problem.id)
        const note: Record<string, unknown> = { problem: problem.kind }
        if (problem.kind === 'broken link') {
            note.link = problem.target
            if (problem.line !== undefined) note.line = problem.line
        }
        if (sug) {
            note.fix = fixText(sug.fix, nameIds)
            note.reason = reasonOf(sug)
            note['suggested by'] = sug.by
        }
        note.ignored = ignored
        rows.push({
            file: { ...row.file },
            note,
            formula: {},
            linkFix: {
                id: problem.id,
                problem: problem.kind,
                target: problem.target,
                ...(sug ? { fix: sug.fix, by: sug.by } : {}),
                ignored,
                ...(store.tried.has(problem.id) ? { tried: true as const } : {}),
                ...(!denied || denied(problem.path) ? { noAi: true as const } : {}),
            },
        })
    }
    return rows
}
