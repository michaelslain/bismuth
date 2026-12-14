// The `links` source and the `/links/*` routes over a story's seeded files, for fakeTransport.
// A real note edit: accepting a fix rewrites the seeded text, so the problem recomputes and the
// row leaves, and undo puts the text back. Not the core algorithm (core/src/linkFix/): just enough
// wikilink handling for the fixtures a story seeds. A problem id is `path::target` (`path::` for a
// lonely note); a story names its seeded fixes by those ids.
import { setAgentStatus } from '../chat/agentAvailability'
import type { FreeAgentStatus } from '../../../core/src/freeAgent'
import type { Row } from '../../../core/src/bases/types'
import type { LinkFix, LinkProblemKind, LinkSuggestion, LinkUndo } from '../../../core/src/linkFix/types'

export type FakeLinkFix = Omit<LinkSuggestion, 'id'>
type Fixture = FakeLinkFix

export type FakeLinksSeed = {
    /** Fixes a row already has when the story opens, by problem id. */
    suggestions?: Record<string, Fixture>
    /** Fixes `/links/suggest` hands out (up to 20 per turn), by problem id. */
    pending?: Record<string, Fixture>
    /** Problem ids already ignored. */
    ignored?: string[]
    /** Keep ignored rows in the rows (a base that does not filter them out). */
    showIgnored?: boolean
}

type Problem = { id: string; kind: LinkProblemKind; path: string; target: string; line?: number }

const WIKI = /(!?)\[\[([^\]|#]+?)(#[^\]|]*)?(\|[^\]]*)?\]\]/g
const stem = (p: string): string => p.replace(/\.md$/, '')
const baseName = (p: string): string => stem(p.split('/').pop()!)

export function createFakeLinks(files: Map<string, string>, seed: FakeLinksSeed) {
    const suggestions = new Map<string, Fixture>(Object.entries(seed.suggestions ?? {}))
    const pending = new Map<string, Fixture>(Object.entries(seed.pending ?? {}))
    const ignored = new Set<string>(seed.ignored ?? [])
    let edits = 0
    const mtimes = new Map<string, number>()

    // A base file is not a note with problems.
    const notes = (): string[] =>
        [...files.entries()].filter(([p, t]) => p.endsWith('.md') && !/^---\ntype: base\n/.test(t)).map(([p]) => p)
    const resolves = (target: string): string | undefined => {
        const key = target.trim().toLowerCase()
        return [...files.keys()].find(
            p => p.toLowerCase() === key || stem(p).toLowerCase() === key || baseName(p).toLowerCase() === key,
        )
    }
    const linksIn = (text: string): { target: string; line: number }[] => {
        const out: { target: string; line: number }[] = []
        text.split('\n').forEach((l, i) => {
            for (const m of l.matchAll(WIKI)) out.push({ target: m[2].trim(), line: i + 1 })
        })
        return out
    }
    const problems = (): Problem[] => {
        const broken: Problem[] = []
        const incoming = new Set<string>()
        const lonely: string[] = []
        for (const path of notes()) {
            const links = linksIn(files.get(path)!)
            const seen = new Set<string>()
            for (const { target, line } of links) {
                const hit = resolves(target)
                if (hit) incoming.add(hit)
                else if (!seen.has(target)) {
                    seen.add(target)
                    broken.push({ id: `${path}::${target}`, kind: 'broken link', path, target, line })
                }
            }
            if (links.length === 0) lonely.push(path)
        }
        return [
            ...broken,
            ...lonely
                .filter(p => !incoming.has(p))
                .map((path): Problem => ({ id: `${path}::`, kind: 'lonely note', path, target: '' })),
        ]
    }
    const sentence = (fix: LinkFix): string =>
        fix.kind === 'retarget'
            ? `link to ${baseName(fix.to)}`
            : fix.kind === 'create'
              ? `make the note ${baseName(fix.path)}`
              : fix.kind === 'unlink'
                ? 'turn into plain text'
                : fix.kind === 'relate'
                  ? `relate to ${baseName(fix.to)}`
                  : 'leave as it is'

    const rows = (): Row[] => {
        const out: Row[] = []
        for (const p of problems()) {
            const isIgnored = ignored.has(p.id)
            if (isIgnored && !seed.showIgnored) continue
            const s = suggestions.get(p.id)
            const text = files.get(p.path)!
            const name = baseName(p.path)
            const note: Record<string, unknown> = { problem: p.kind, ignored: isIgnored }
            if (p.target) note.link = p.target
            if (p.line) note.line = p.line
            if (s) {
                note.fix = sentence(s.fix)
                note.reason = s.reason
                note['suggested by'] = s.by
            }
            out.push({
                file: {
                    name,
                    basename: name,
                    path: p.path,
                    folder: p.path.includes('/') ? p.path.slice(0, p.path.lastIndexOf('/')) : '',
                    ext: 'md',
                    size: text.length,
                    ctime: 0,
                    mtime: mtimes.get(p.path) ?? 0,
                    tags: [],
                    links: [],
                },
                note,
                formula: {},
                linkFix: { id: p.id, problem: p.kind, target: p.target, fix: s?.fix, by: s?.by, ignored: isIgnored },
            })
        }
        const byKind = (r: Row): number => (r.linkFix!.problem === 'broken link' ? 0 : 1)
        return out.sort((a, b) => byKind(a) - byKind(b) || b.file.mtime - a.file.mtime)
    }

    const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const rewrite = (text: string, target: string, f: (m: RegExpMatchArray) => string): string =>
        text.replace(new RegExp(`(!?)\\[\\[${escape(target)}(#[^\\]|]*)?(\\|[^\\]]*)?\\]\\]`, 'g'), (...a) =>
            f(a as unknown as RegExpMatchArray),
        )

    const apply = (target: string, fix: LinkFix, text: string): string => {
        if (fix.kind === 'retarget')
            return rewrite(text, target, m => `${m[1]}[[${stem(fix.to)}${m[2] ?? ''}${m[3] ?? ''}]]`)
        if (fix.kind === 'unlink')
            return rewrite(text, target, m => (m[3] ? m[3].slice(1) : target))
        if (fix.kind === 'relate') {
            const line = `related: ["[[${stem(fix.to)}]]"]`
            return text.startsWith('---\n')
                ? text.replace(/^---\n/, `---\n${line}\n`)
                : `---\n${line}\n---\n${text}`
        }
        return text
    }

    const fail = (message: string): never => {
        throw new Error(message)
    }

    return {
        rows,
        /** The route's reply, or undefined for a path that is not a `/links/*` route. */
        post(pathname: string, body: unknown): unknown {
            if (pathname === '/links/accept') {
                const { id, path, fix } = body as { id: string; path: string; fix: LinkFix }
                const p = problems().find(x => x.id === id)
                if (!p) return fail('that problem is gone, so nothing was changed')
                let undo: LinkUndo
                if (fix.kind === 'create') {
                    const after = `# ${baseName(fix.path)}\n`
                    files.set(fix.path, after)
                    undo = { path: fix.path, before: null, after }
                } else {
                    const before = files.get(path)!
                    const after = apply(p.target, fix, before)
                    files.set(path, after)
                    mtimes.set(path, ++edits)
                    undo = { path, before, after }
                }
                return { undo }
            }
            if (pathname === '/links/undo') {
                const { undo } = body as { undo: LinkUndo }
                if (files.get(undo.path) !== undo.after) return fail('the note changed since, so it was left alone')
                if (undo.before === null) files.delete(undo.path)
                else files.set(undo.path, undo.before)
                return {}
            }
            if (pathname === '/links/ignore') {
                const { id, ignored: on } = body as { id: string; ignored: boolean }
                if (on) ignored.add(id)
                else ignored.delete(id)
                return {}
            }
            if (pathname === '/links/suggest') {
                const { ids } = body as { ids: string[] }
                let suggested = 0
                for (const id of ids.slice(0, 20)) {
                    const f = pending.get(id)
                    if (!f) continue
                    pending.delete(id)
                    suggestions.set(id, f)
                    suggested++
                }
                return { suggested, failed: 0 }
            }
            if (pathname === '/links/base') return { path: 'broken and lonely notes.base.jsonl', created: false }
            return undefined
        },
    }
}

/** One problem row as the `links` source builds it, for a story that renders a cell or the bar on
 *  its own: `sampleLinkRow(3, { fix: ..., sentence: 'link to Kant' })`. */
export function sampleLinkRow(
    i: number,
    o: { fix?: LinkFix; sentence?: string; ignored?: boolean; kind?: LinkProblemKind } = {},
): Row {
    const kind = o.kind ?? 'broken link'
    const name = `Note ${i}`
    const note: Record<string, unknown> = { problem: kind, ignored: !!o.ignored }
    if (kind === 'broken link') note.link = `Missing ${i}`
    if (o.sentence) note.fix = o.sentence
    return {
        file: {
            name,
            basename: name,
            path: `${name}.md`,
            folder: '',
            ext: 'md',
            size: 0,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note,
        formula: {},
        linkFix: {
            id: `${name}.md::${kind === 'broken link' ? `Missing ${i}` : ''}`,
            problem: kind,
            target: kind === 'broken link' ? `Missing ${i}` : '',
            fix: o.fix,
            ignored: !!o.ignored,
        },
    }
}

/** Tell the app whether an ai agent is installed (what `/agents/free` reports on desktop), so a
 *  story can show or hide the `suggest fixes` bar. */
export function seedAgents(installed: boolean): void {
    setAgentStatus({ backends: [{ id: 'claude', label: 'Claude', installed }] } as unknown as FreeAgentStatus)
}
