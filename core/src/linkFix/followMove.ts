// core/src/linkFix/followMove.ts
// The links of one file after something in the vault moved: each `[[link]]`, `[link](address)` and folder in a
// base's filter that led to a file or folder still leads to it. Only the text that names the file changes, and
// only where the link would lead elsewhere or nowhere: aliases, headings, embeds' sizes and every other byte stay,
// and a link that led nowhere stays as it is. Pure (no I/O, no node:* or Bun import).
import { nameLike, type LinkPlace, type LinkPlaces } from '../linkFollow'
import { innerParts, splitWikilinkInner } from '../wikilinkParts'
import { blankCode, fencesOf } from '../noteFences'
import { folderRefsOf, mayHoldFolder, type FolderRef } from './folderRefs'
import { mayHoldMdLink, mdLike, mdLinksOf, type MdLink, type MdPlace, type MdPlaces } from './mdLinks'
import { applyEdits, type Edit } from './rewrite'
import { frontmatterOf, isRecord } from './values'
import { parseListSource, readBody } from '../bases/rows'

export type Move = {
    /** Where links led before the move, and where they lead after it. */
    before: LinkPlaces
    after: LinkPlaces
    /** The same for markdown's own links; without it they stay. */
    md?: { before: MdPlaces; after: MdPlaces }
    /** Where a file or folder (`dir/`) of before the move is after it. */
    moved: (path: string) => string
    /** The path of the file whose links these are, before the move and after it: an address is read from there. */
    note?: { was: string; now: string }
    /** What the earlier move that this one takes back did in this file. */
    undone?: { kept: ReadonlySet<string>; written: ReadonlySet<string>; isSame: boolean }
    /** Files the caller may not see: a link to one stays, since a new name for it would tell where it is. */
    hidden?: (path: string) => boolean
}

export type Followed = {
    text: string
    /** What was changed in the text that was read, in order. */
    edits: Edit[]
    /** How many links now name another target. */
    links: number
    /** How many should and could not, because no name written there leads to the file. */
    left: number
    /** Targets that stay as they are and lead, or may lead, elsewhere than before: taking the move back leaves them. */
    kept: string[]
    /** Targets that links got. */
    written: string[]
}

const LINK = /(!?)\[\[([^\]\n]+?)\]\]/g

/** Something in a text that names a file or folder: `[[raw]]`, an address or a folder in an expression. */
export type Ref = { start: number; end: number; raw: string } & (
    | { kind: 'wiki'; embed: boolean; inner: string; innerAt: number }
    | { kind: 'md'; link: MdLink }
    | { kind: 'folder'; ref: FolderRef }
)

/** What names a file in `masked`, a text with its code blanked, in order. */
export function refsOf(masked: string, hasFolders = true): Ref[] {
    const out: Ref[] = []
    if (masked.includes('[['))
        for (const hit of masked.matchAll(LINK)) {
            const inner = hit[2]!
            const { target: raw } = splitWikilinkInner(inner)
            if (!raw) continue
            const start = hit.index! + hit[1]!.length + 2 + inner.slice(0, innerParts(inner).targetEnd).indexOf(raw)
            out.push({ kind: 'wiki', start, end: start + raw.length, raw, embed: hit[1] === '!', inner, innerAt: hit.index! + hit[1]!.length + 2 })
        }
    for (const link of mdLinksOf(masked)) out.push({ kind: 'md', start: link.start, end: link.end, raw: link.raw, link })
    if (hasFolders) for (const ref of folderRefsOf(masked)) out.push({ kind: 'folder', start: ref.start, end: ref.end, raw: ref.raw, ref })
    out.sort((x, y) => x.start - y.start)
    let end = -1
    return out.filter(r => r.start >= end && ((end = r.end), true))
}

/** Whether a text may hold something for a move to follow. */
export const mayHoldRefs = (text: string): boolean => text.includes('[[') || mayHoldMdLink(text) || mayHoldFolder(text)

/** `raw` in the sets of what a move kept and wrote. */
export const keyOf = (ref: Ref, raw: string) => (ref.kind === 'wiki' ? raw : ref.kind === 'md' ? `](${raw}` : `"${raw}`)

/** What `raw`, written where `ref` stands, leads to before or after the move. */
export function placeOf(ref: Ref, raw: string, m: Move, side: 'before' | 'after'): LinkPlace | null {
    if (ref.kind === 'wiki') return m[side].find(raw, ref.embed)
    if (ref.kind === 'md') return m.md?.[side].find(raw, (side === 'before' ? m.note?.was : m.note?.now) ?? '', ref.link.embed) ?? null
    const file = ref.ref.isFile ? m[side].find(raw) : null
    if (file?.exact && file.path === raw) return file
    return m[side].find(raw.endsWith('/') ? raw : `${raw}/`)
}

/** The name of `path` after the move, written as `raw` is. */
function nameOf(ref: Ref, raw: string, was: LinkPlace, path: string, m: Move, isStrict: boolean): string | null {
    if (ref.kind === 'wiki') return nameLike(raw, path, m.after, ref.embed) ?? null
    if (ref.kind === 'md') return (m.md && mdLike(ref.link, (was as MdPlace).how, path, m.note?.now ?? '', m.md.after, isStrict)) ?? null
    const name = path.endsWith('/') && !raw.endsWith('/') ? path.slice(0, -1) : path
    // `startsWith("read")` is true of `reading` too, which did not move
    if (ref.ref.isPrefix && (m.md?.before.isPrefixOfOthers(raw) || m.md?.after.isPrefixOfOthers(name))) return null
    return /["'\\\r\n]/.test(name) ? null : name
}

/** What `raw` is after the move: itself when it still leads to its file, or when it led to none. Null when no
 *  name leads there, or when it cannot be told which file it led to. */
function follow(ref: Ref, raw: string, m: Move, isStrict: boolean): string | null {
    // the earlier move left this name on a link. It gave it to another too, or someone wrote here since and may mean
    // the file that has the name now: they cannot be told apart
    const key = keyOf(ref, raw)
    if (m.undone?.kept.has(key)) return m.undone.isSame && !m.undone.written.has(key) ? raw : null
    const was = placeOf(ref, raw, m, 'before')
    if (!was || m.hidden?.(was.path)) return raw
    const now = placeOf(ref, raw, m, 'after')
    // several files had the name, and now it leads to one of them or to none
    if (!was.sure) return now?.sure === false ? raw : null
    const path = m.moved(was.path)
    // a folder that the move emptied is still there
    if (!now && path === was.path && path.endsWith('/') && (ref.kind !== 'md' || m.note?.was === m.note?.now)) return raw
    // a name found by its path stays a path: the file must not merely share its last part
    const isName = ref.kind === 'wiki' && !raw.includes('/')
    if (now?.sure && now.path === path && (now.exact || !was.exact || isName)) return raw
    return nameOf(ref, raw, was, path, m, isStrict)
}

/** Whether `raw`, left as it is, leads elsewhere than before the move, or may. */
function leadsElsewhere(ref: Ref, raw: string, m: Move): boolean {
    const was = placeOf(ref, raw, m, 'before')
    const now = placeOf(ref, raw, m, 'after')
    if (!was || !now) return was !== now
    return !was.sure || !now.sure || now.path !== m.moved(was.path)
}

/** How the text around a link writes the characters of a name, and reads them. */
type Quoting = { write: (name: string) => string | null; read: (raw: string) => string }
const PLAIN: Quoting = { write: s => s, read: s => s }
const SINGLE: Quoting = { write: s => s.replace(/'/g, "''"), read: s => s.replace(/''/g, "'") }
const DOUBLE: Quoting = { write: s => JSON.stringify(s).slice(1, -1), read: s => s.replace(/\\(["\\/])/g, '$1') }
/** An unquoted value: a name with a sign of YAML's own in it is not written. */
const BARE: Quoting = { write: s => (/^[-'&*!%@`>?{]|["\\{}]| #|: |:$/.test(s) ? null : s), read: s => s }

/** `q` inside a quote of an expression, as in `contains('[[Name]]')`: a name with that quote would end it. */
const inside = (quote: string, q: Quoting): Quoting => ({ ...q, write: s => (s.includes(quote) || s.includes('\\') ? null : q.write(s)) })

/** An edit, with what it wrote and, where the target it replaces leads elsewhere now, that target. */
type Made = Edit & { written: string; kept?: string }
type Scan = Omit<Followed, 'text'> & { made: Made[] }

const NOTHING = { edits: [], links: 0, left: 0, kept: [], written: [] }

type Where = {
    quoting: (at: number) => Quoting
    start?: number
    end?: number
    /** Whether an expression may stand here, which names folders. */
    hasFolders?: boolean
    /** Whether a quote or a bracket in an address would end a value around it. */
    isStrict?: boolean
    /** Whether the text is YAML that nothing checks after the change. */
    isDrawn?: boolean
}

/** The edits to the links of `masked`, which is `text` with its code blanked, between `start` and `end`. */
function scan(text: string, masked: string, m: Move, where: Where): Scan {
    const { quoting, start = 0, end = masked.length, hasFolders = false, isStrict = false, isDrawn = false } = where
    const out: Scan = { edits: [], made: [], links: 0, left: 0, kept: [], written: [] }
    const kept = new Set<string>()
    const written = new Set<string>()
    for (const ref of refsOf(masked.slice(start, end), hasFolders)) {
        const at = start + ref.start
        // a name with code in it does not read as one
        const [from, whole] = ref.kind === 'wiki' ? [start + ref.innerAt, ref.inner] : [at, ref.raw]
        if (text.slice(from, from + whole.length) !== whole) continue
        const q = ref.kind === 'wiki' ? quoting(from) : PLAIN
        const target = q.read(ref.raw)
        const next = follow(ref, target, m, isStrict)
        const isCut = isDrawn && ref.kind === 'folder' && next !== null && / #|: /.test(next)
        const name = next === null || next === target || isCut ? null : q.write(next)
        if (name === null) {
            if (next !== target) out.left++
            if (leadsElsewhere(ref, target, m)) kept.add(keyOf(ref, target))
            continue
        }
        const isLost = leadsElsewhere(ref, target, m)
        out.made.push({ start: at, end: at + ref.raw.length, text: name, written: keyOf(ref, next!), ...(isLost && { kept: keyOf(ref, target) }) })
        out.links++
        written.add(keyOf(ref, next!))
    }
    out.edits = out.made
    out.kept = [...kept]
    out.written = [...written]
    return out
}

/** Reads the quotes around links that are asked about in order: of YAML with `yaml`, and of an expression. */
function quotesOf(text: string, yaml = true): (at: number) => Quoting {
    let line = -1
    let i = 0
    let open = ''
    let openedAt = -1
    return at => {
        const start = text.lastIndexOf('\n', at - 1) + 1
        if (start !== line || at < i) [line, i, open, openedAt] = [start, start, '', -1]
        for (; yaml && i < at; i++) {
            const c = text[i]!
            if (open === '"' && c === '\\') i++
            else if (open) open = c === open ? '' : open
            else if ((c === '"' || c === "'") && (i === start || /[\s,:[{-]/.test(text[i - 1]!))) [open, openedAt] = [c, i]
        }
        const q = !yaml ? PLAIN : open === "'" ? SINGLE : open === '"' ? DOUBLE : BARE
        const before = at - (text[at - 3] === '!' ? 4 : 3)
        const quote = before >= start && before !== openedAt ? text[before]! : ''
        return quote === "'" || quote === '"' ? inside(quote, q) : q
    }
}

/** Whether `after` is `before` with none but links changed, each to the target it has after the move. */
function sameText(before: string, after: string, m: Move): boolean {
    if (before === after) return true
    const was = refsOf(before)
    const now = refsOf(after)
    if (was.length !== now.length) return false
    let [i, j] = [0, 0]
    for (const [k, a] of was.entries()) {
        const b = now[k]!
        if (before.slice(i, a.start) !== after.slice(j, b.start) || a.kind !== b.kind) return false
        if (a.raw !== b.raw && follow(a, a.raw, m, true) !== b.raw) return false
        i = a.end
        j = b.end
    }
    return before.slice(i) === after.slice(j)
}

/** Whether `after` holds the values of `before`, with none but links in them changed. */
function sameFollowed(before: unknown, after: unknown, m: Move): boolean {
    if (typeof before === 'string') return typeof after === 'string' && sameText(before, after, m)
    if (Array.isArray(before)) {
        if (!Array.isArray(after) || after.length !== before.length) return false
        // an unquoted `[[Name]]` is a list in a list
        const one = before.length === 1 && Array.isArray(before[0]) ? before[0] : null
        if (one && one.length > 0 && one.every(v => typeof v !== 'object')) {
            const now = after[0]
            return sameText(`[[${one.join(', ')}]]`, Array.isArray(now) ? `[[${now.join(', ')}]]` : '', m)
        }
        return before.every((b, i) => sameFollowed(b, after[i], m))
    }
    if (isRecord(before)) {
        if (!isRecord(after)) return false
        const keys = Object.keys(before)
        return keys.length === Object.keys(after).length && keys.every(k => k in after && sameFollowed(before[k], after[k], m))
    }
    if (before instanceof Date) return after instanceof Date && +before === +after
    return Object.is(before, after)
}

/** `found` with those of its links alone that `chosen` picks. The others stay as they are, and are noted so. */
function withOnly(found: Scan, chosen: Made[]): Scan {
    const isChosen = new Set(chosen)
    const lost = found.made.filter(e => !isChosen.has(e))
    if (!lost.length) return found
    return {
        ...found,
        edits: chosen,
        made: chosen,
        links: chosen.length,
        left: found.left + lost.length,
        kept: [...new Set([...found.kept, ...lost.flatMap(e => e.kept ?? [])])],
        written: [...new Set(chosen.map(e => e.written))],
    }
}

/** Those of `made` that `isSafe` allows together, found by halves with at most `tries` questions; what is not asked
 *  about is not among them. */
function safeOf(made: Made[], isSafe: (some: Made[]) => boolean, tries: number): Made[] {
    let safe: Made[] = []
    const add = (some: Made[]) => {
        if (!some.length || tries-- <= 0) return
        if (isSafe([...safe, ...some])) safe = [...safe, ...some]
        else if (some.length > 1) {
            const half = some.length >> 1
            add(some.slice(0, half))
            add(some.slice(half))
        }
    }
    add(made)
    return safe
}

/** Fewer questions about a longer text, which takes longer to read each time, and no fewer than `least`. */
const triesFor = (length: number, least = 8) => Math.max(least, Math.min(200, Math.floor(1_000_000 / (length + 1))))

/** `found` with the links alone after which the values that `read` finds in `text` are as before, but for the links. */
function onlySafe(text: string, found: Scan, m: Move, read: (text: string) => unknown, tries: number): Scan {
    if (!found.made.length) return found
    const was = read(text)
    return withOnly(found, was === null ? [] : safeOf(found.made, some => sameFollowed(was, read(applyEdits(text, some)), m), tries))
}

function yamlList(text: string): unknown[] | null {
    try {
        const v: unknown = parseListSource(text).doc.toJS()
        return Array.isArray(v) ? v : null
    } catch {
        return null
    }
}

/** The same for the rows of a YAML list from `head` on. Each row with a link is read alone, so a long list is not read
 *  again for every link in it; one that cannot be read alone is read with all of them, and stays where those do not read. */
function onlySafeRows(text: string, head: number, found: Scan, m: Move): Scan {
    if (!found.made.length) return found
    const indent = /^([ \t]*)-(?=\s|$)/m.exec(text.slice(head))?.[1] ?? ''
    const starts = Array.from(text.slice(head).matchAll(new RegExp(`^${indent}-(?=\\s|$)`, 'gm')), r => head + r.index)
    const safe: Made[] = []
    const whole: Made[] = []
    let i = 0
    // above the first row are comments
    for (; i < found.made.length && found.made[i]!.start < (starts[0] ?? text.length); i++) {
        const at = found.made[i]!.start
        const isComment = /^\s*#/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at))
        ;(isComment ? safe : whole).push(found.made[i]!)
    }
    for (const [k, start] of starts.entries()) {
        const end = starts[k + 1] ?? text.length
        const from = i
        while (i < found.made.length && found.made[i]!.start < end) i++
        const here = found.made.slice(from, i)
        if (!here.length) continue
        const row = text.slice(start, end)
        const was = yamlList(row)
        if (was?.length !== 1) {
            whole.push(...here)
            continue
        }
        const next = (some: Made[]) => yamlList(applyEdits(row, some.map(e => ({ ...e, start: e.start - start, end: e.end - start }))))
        safe.push(...safeOf(here, some => sameFollowed(was, next(some), m), triesFor(row.length)))
    }
    if (!whole.length) return withOnly(found, safe)
    const was = yamlList(text.slice(head))
    if (!was) return withOnly(found, safe)
    const inOrder = (some: Made[]) => [...safe, ...some].sort((a, b) => a.start - b.start)
    return withOnly(found, inOrder(safeOf(whole, some => sameFollowed(was, yamlList(applyEdits(text, inOrder(some)).slice(head)), m), triesFor(text.length))))
}

/** The rows of a table in the body of a markdown base, and how much of it is none. */
function rowsOf(text: string): unknown {
    const { block } = frontmatterOf(text)
    const { rows, unread } = readBody(text.slice(text.indexOf(block) + block.length), { name: '', path: '' }, 1)
    return [rows.map(r => r.note), unread?.count ?? 0]
}

/** Blocks whose text names a base or a note for the page to draw, and is no code to read. */
const DRAWN = /^\s*(query|live-graph|vega-lite)\b/

/** Where the text of each block that draws something from the vault starts and ends. */
function drawnBlocks(text: string): { start: number; end: number }[] {
    return fencesOf(text).filter(f => DRAWN.test(f.info))
}

const joined = (scans: Omit<Scan, 'edits' | 'made'>[]) => ({
    links: scans.reduce((n, s) => n + s.links, 0),
    left: scans.reduce((n, s) => n + s.left, 0),
    kept: [...new Set(scans.flatMap(s => s.kept))],
    written: [...new Set(scans.flatMap(s => s.written))],
})

function total(scans: Scan[], text: string): Followed {
    const edits = scans.flatMap(s => s.edits).sort((a, b) => a.start - b.start).map(({ start, end, text: name }) => ({ start, end, text: name }))
    return { text: applyEdits(text, edits), edits, ...joined(scans) }
}

/** The links of a note followed: its properties, its text outside code, and the blocks that draw from the vault. A
 *  link in a property or in a row of a base is changed only when every other value still reads the same. `isConfig` for a text of a base's
 *  config, where a link or a folder's name may stand in an expression. */
export function followNote(text: string, m: Move, isConfig = false): Followed {
    if (!mayHoldRefs(text)) return { text, ...NOTHING }
    const bom = text.startsWith('\uFEFF') ? 1 : 0
    const { block, data } = frontmatterOf(text)
    const head = bom + block.length
    const masked = text.slice(0, head) + blankCode(text.slice(head))
    const isBase = data?.type === 'base'
    const found = scan(text, masked, m, { quoting: quotesOf(text), end: head, hasFolders: isBase, isStrict: true })
    const props = onlySafe(text, found, m, t => frontmatterOf(t).data, triesFor(head))
    const isList = isBase && /^\s*(?:#[^\n]*\n\s*)*-(?:\s|$)/.test(text.slice(head))
    const quoting = isConfig || isList ? quotesOf(text, isList) : () => PLAIN
    const inBody = scan(text, masked, m, { quoting, start: head, hasFolders: isConfig, isStrict: isConfig || isBase })
    const body = isList ? onlySafeRows(text, head, inBody, m) : isBase ? onlySafe(text, inBody, m, rowsOf, triesFor(text.length, 40)) : inBody
    const drawn = drawnBlocks(text.slice(head)).map(q =>
        scan(text, text, m, { quoting: quotesOf(text), start: head + q.start, end: head + q.end, hasFolders: true, isStrict: true, isDrawn: true }),
    )
    return total([props, body, ...drawn], text)
}

/** Every ref that a move reads in a note or, with `isBase`, a `.base.jsonl`, in order. */
export function refsIn(text: string, isBase: boolean): Ref[] {
    const ofNote = (note: string, isConfig = false): Ref[] => {
        const { block, data } = frontmatterOf(note)
        const head = (note.startsWith('\uFEFF') ? 1 : 0) + block.length
        const body = note.slice(head)
        return [
            ...refsOf(note.slice(0, head), data?.type === 'base'),
            ...refsOf(blankCode(body), isConfig),
            ...drawnBlocks(body).flatMap(q => refsOf(body.slice(q.start, q.end))),
        ]
    }
    if (!isBase) return ofNote(text)
    const out: Ref[] = []
    for (const [i, whole] of text.split('\n').entries()) {
        const line = i === 0 ? whole.replace(/^\uFEFF/, '') : whole
        if (mayHoldRefs(line) && isJson(line))
            mapStrings(line, literal => {
                out.push(...ofNote(JSON.parse(literal) as string, i === 0))
                return literal
            })
    }
    return out
}

/** `line` with each JSON string of it as `write` gives it; outside of one, `[[` means lists. */
function mapStrings(line: string, write: (literal: string, end: number) => string): string {
    let out = ''
    let from = 0
    for (let open = line.indexOf('"'); open !== -1; open = line.indexOf('"', from)) {
        let end = open + 1
        while (end < line.length && line[end] !== '"') end += line[end] === '\\' ? 2 : 1
        out += line.slice(from, open) + write(line.slice(open, end + 1), end + 1)
        from = end + 1
    }
    return out + line.slice(from)
}

/** The links of a `.base.jsonl` followed, in its rows and in the notes and folders its config names. Only a string
 *  that holds such a link is written again. */
export function followBase(text: string, m: Move): Followed {
    if (!mayHoldRefs(text)) return { text, ...NOTHING }
    const found: Followed[] = []
    const edits: Edit[] = []
    let at = 0
    const lines = text.split('\n').map((whole, i) => {
        const bom = i === 0 && whole.startsWith('\uFEFF') ? '\uFEFF' : ''
        const line = whole.slice(bom.length)
        const start = at + bom.length
        at += whole.length + 1
        if (!mayHoldRefs(line) || !isJson(line)) return whole
        return bom + mapStrings(line, (literal, end) => {
            const isKey = /^\s*:/.test(line.slice(end, end + 20))
            if (isKey || !mayHoldRefs(literal)) return literal
            const f = followNote(JSON.parse(literal) as string, m, i === 0)
            found.push(f)
            if (!f.links) return literal
            const next = JSON.stringify(f.text)
            edits.push({ start: start + end - literal.length, end: start + end, text: next })
            return next
        })
    })
    return { text: lines.join('\n'), edits, ...joined(found) }
}

function isJson(line: string): boolean {
    try {
        JSON.parse(line)
        return true
    } catch {
        return false
    }
}
