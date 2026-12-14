// What the vault remembers about link problems: the fixes suggested for them and the ones the
// person refused. One JSON line per problem id in `.daemon/link-fixes.jsonl`. The file is read and
// rewritten whole through FileAccess (so it works on iOS), atomically; writers in one process queue
// behind each other and, where FileAccess has a lock, across processes, so two suggestions landing
// together both survive. Only a missing file reads as
// empty: any other read failure rejects, so a rewrite never replaces a file it could not read. A line
// this code does not understand is written back as it was.
import { AppError } from '../error'
import { getFileAccess } from '../fileAccess'
import type { LinkFix, LinkSuggestion } from './types'

export const LINK_FIXES_FILE = '.daemon/link-fixes.jsonl'

type Line = {
    id: string
    ignored?: true
    /** The ai was asked about this problem and gave no usable answer. */
    tried?: true
    fix?: LinkFix
    reason?: string
    by?: LinkSuggestion['by']
    /** Keys this code does not read, written back as they were. */
    extra?: Record<string, unknown>
    /** The line as read; dropped when the line is changed, so an untouched line keeps its bytes. */
    raw?: string
}

type Store = { lines: Map<string, Line>; foreign: string[] }

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

function isLinkFix(v: unknown): v is LinkFix {
    if (!v || typeof v !== 'object') return false
    const f = v as Record<string, unknown>
    switch (f.kind) {
        case 'retarget':
        case 'relate':
            return str(f.to)
        case 'create':
            return str(f.path)
        case 'unlink':
        case 'leave':
            return true
        default:
            return false
    }
}

function parseLine(raw: string): Line | null {
    let v: unknown
    try {
        v = JSON.parse(raw)
    } catch {
        return null
    }
    if (!v || typeof v !== 'object') return null
    const o = v as Record<string, unknown>
    if (!str(o.id)) return null
    const line: Line = { id: o.id, raw }
    if (o.ignored === true) line.ignored = true
    if (o.tried === true) line.tried = true
    if (isLinkFix(o.fix) && typeof o.reason === 'string' && (o.by === 'bismuth' || o.by === 'ai')) {
        line.fix = o.fix
        line.reason = o.reason
        line.by = o.by
    }
    const known = new Set(['id', 'ignored', 'tried', ...(line.fix ? ['fix', 'reason', 'by'] : [])])
    const extra = Object.fromEntries(Object.entries(o).filter(([k]) => !known.has(k)))
    if (Object.keys(extra).length) line.extra = extra
    return line
}

/** A read that failed because the file is not there (node `ENOENT`, or the Tauri plugin's message). */
const isMissing = (e: unknown): boolean =>
    (e as { code?: unknown } | null)?.code === 'ENOENT' ||
    /no such file|os error 2\b/i.test(String((e as { message?: unknown } | null)?.message ?? e))

async function readLines(root: string): Promise<Store> {
    const store: Store = { lines: new Map(), foreign: [] }
    const fa = await getFileAccess()
    let text: string
    try {
        text = await fa.readNote(root, LINK_FIXES_FILE)
    } catch (e) {
        if (isMissing(e)) return store
        throw e
    }
    for (const raw of text.split('\n')) {
        if (!raw.trim()) continue
        const line = parseLine(raw)
        if (line) store.lines.set(line.id, line)
        else store.foreign.push(raw)
    }
    return store
}

const serialize = (l: Line): string => {
    if (l.raw !== undefined) return l.raw
    const { raw: _raw, extra, ...own } = l
    return JSON.stringify({ ...extra, ...own })
}

/** Marks a line changed: its saved bytes no longer describe it. */
const touch = (l: Line): Line => {
    delete l.raw
    return l
}

const chains = new Map<string, Promise<unknown>>()

/** Most times one update starts over because it lost the lock before writing; then it rejects. */
const UPDATE_TRIES = 3

/** Runs `mutate` on the file's lines and writes them back, after every earlier update of `root`.
 *  `mutate` runs again on freshly read lines when the lock was lost before the write. */
function update(root: string, mutate: (lines: Map<string, Line>) => void): Promise<void> {
    const run = async () => {
        const fa = await getFileAccess()
        const change = async (stillHeld: () => boolean): Promise<boolean> => {
            const { lines, foreign } = await readLines(root)
            mutate(lines)
            const body = [...foreign, ...[...lines.values()].map(serialize)].join('\n')
            const bytes = new TextEncoder().encode(body ? `${body}\n` : '')
            // another process took the lock over and may have written: these lines are out of date
            if (!stillHeld()) return false
            await fa.writeBinary(root, LINK_FIXES_FILE, bytes)
            return true
        }
        // the app's server and the CLI both rewrite the file whole: one lock across processes
        for (let i = 0; i < UPDATE_TRIES; i++)
            if (await (fa.lock ? fa.lock(root, LINK_FIXES_FILE, change) : change(() => true))) return
        throw new AppError('FILE_LOCKED', `${LINK_FIXES_FILE} is busy: its lock was lost before every write`, 503)
    }
    const next = (chains.get(root) ?? Promise.resolve()).then(run, run)
    chains.set(root, next)
    void next.then(
        () => chains.get(root) === next && chains.delete(root),
        () => chains.get(root) === next && chains.delete(root),
    )
    return next
}

export async function loadLinkFixes(
    root: string,
): Promise<{ suggestions: Map<string, LinkSuggestion>; ignored: Set<string>; tried: Set<string> }> {
    const suggestions = new Map<string, LinkSuggestion>()
    const ignored = new Set<string>()
    const tried = new Set<string>()
    for (const l of (await readLines(root)).lines.values()) {
        if (l.ignored) ignored.add(l.id)
        if (l.tried) tried.add(l.id)
        if (l.fix) suggestions.set(l.id, { id: l.id, fix: l.fix, reason: l.reason!, by: l.by! })
    }
    return { suggestions, ignored, tried }
}

const sameFix = (a: LinkFix, b: LinkFix | undefined) => b !== undefined && JSON.stringify(a) === JSON.stringify(b)

/** A line worth keeping: it holds a refusal, a suggestion or a failed attempt. */
const keeps = (l: Line) => l.ignored || l.fix || l.tried

export function saveSuggestions(root: string, suggestions: LinkSuggestion[]): Promise<void> {
    if (suggestions.length === 0) return Promise.resolve()
    return update(root, lines => {
        for (const s of suggestions) {
            const line = touch(lines.get(s.id) ?? { id: s.id })
            line.fix = s.fix
            line.reason = s.reason
            line.by = s.by
            delete line.tried
            lines.set(s.id, line)
        }
    })
}

/** For problems the ai replied to without a usable answer: drops the suggestion the caller saw
 *  (`seen`, its fix per id) only while it is still the one stored, then marks the problem tried. A
 *  different suggestion on the line is a newer one: it stays, and the problem is not marked tried. */
export function retireUnanswered(root: string, seen: Map<string, LinkFix | undefined>): Promise<void> {
    if (seen.size === 0) return Promise.resolve()
    return update(root, lines => {
        for (const [id, was] of seen) {
            const had = lines.get(id)
            if (had?.fix && !sameFix(had.fix, was)) continue
            const line = touch(had ?? { id })
            delete line.fix
            delete line.reason
            delete line.by
            line.tried = true
            lines.set(id, line)
        }
    })
}

export function setIgnored(root: string, id: string, ignored: boolean): Promise<void> {
    return update(root, lines => {
        const line = touch(lines.get(id) ?? { id })
        if (ignored) line.ignored = true
        else delete line.ignored
        if (keeps(line)) lines.set(id, line)
        else lines.delete(id)
    })
}

/** Forgets the suggestion (fix, reason, by) kept for these problems, each only while the fix stored is
 *  still the one the caller saw (`seen`, its fix per id): a newer one stays. A refusal or a failed attempt
 *  on the same line stays too. A line left holding nothing is dropped. */
export function dropSuggestions(root: string, seen: Map<string, LinkFix>): Promise<void> {
    if (seen.size === 0) return Promise.resolve()
    return update(root, lines => {
        for (const [id, was] of seen) {
            const had = lines.get(id)
            if (!had?.fix || !sameFix(had.fix, was)) continue
            const line = touch(had)
            delete line.fix
            delete line.reason
            delete line.by
            if (keeps(line)) lines.set(id, line)
            else lines.delete(id)
        }
    })
}

/** Empties the reason of every stored suggestion `leaks` is true for; the fix stays, so the problem is
 *  not asked about again. With `seen` (its fix per id), only those suggestions, and only while the fix
 *  stored is still the one the caller saw. */
export function blankReasons(root: string, leaks: (reason: string) => boolean, seen?: Map<string, LinkFix>): Promise<void> {
    return update(root, lines => {
        for (const line of lines.values())
            if (line.fix && leaks(line.reason!) && (!seen || sameFix(line.fix, seen.get(line.id)))) touch(line).reason = ''
    })
}
