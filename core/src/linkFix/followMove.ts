// core/src/linkFix/followMove.ts
// The links of one file after something in the vault moved: each `[[link]]` that led to a file still
// leads to it. Only the text between the brackets that names the file changes, and only where the link
// would lead elsewhere or nowhere: aliases, headings, embeds' sizes and every other byte stay, and a
// link that led nowhere stays as it is. Pure (no I/O, no node:* or Bun import).
import { nameLike, type LinkPlaces } from '../linkFollow'
import { innerParts, splitWikilinkInner } from '../wikilinkParts'
import { blankCode, fencesOf } from './fences'
import { applyEdits, type Edit } from './rewrite'
import { frontmatterOf, isRecord } from './values'

export type Move = {
    /** Where links led before the move, and where they lead after it. */
    before: LinkPlaces
    after: LinkPlaces
    /** Where a file or folder (`dir/`) of before the move is after it. */
    moved: (path: string) => string
    /** What the earlier move that this one takes back did in this file. */
    undone?: { kept: ReadonlySet<string>; written: ReadonlySet<string>; isSame: boolean }
    /** Files the caller may not see: a link to one stays, since a new name for it would tell where it is. */
    hidden?: (path: string) => boolean
}

export type Followed = {
    text: string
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

/** The target `target` has after the move: itself when it still leads to its file, or when it led to
 *  none. Null when no name leads there, or when it cannot be told which file it led to. */
function follow(target: string, embed: boolean, m: Move): string | null {
    // the earlier move left this name on a link. It gave it to another too, or someone wrote here since and may mean
    // the file that has the name now: they cannot be told apart
    if (m.undone?.kept.has(target)) return m.undone.isSame && !m.undone.written.has(target) ? target : null
    const was = m.before.find(target, embed)
    if (!was || m.hidden?.(was.path)) return target
    const now = m.after.find(target, embed)
    // several files had the name, and now it leads to one of them or to none
    if (!was.sure) return now?.sure === false ? target : null
    const path = m.moved(was.path)
    // a folder that the move emptied is still there
    if (!now && path === was.path && path.endsWith('/')) return target
    // a name found by its path stays a path: the file must not merely share its last part
    if (now?.sure && now.path === path && (now.exact || !was.exact || !target.includes('/'))) return target
    return nameLike(target, path, m.after, embed) ?? null
}

/** Whether `target`, left as it is, leads elsewhere than before the move, or may. */
function leadsElsewhere(target: string, embed: boolean, m: Move): boolean {
    const was = m.before.find(target, embed)
    const now = m.after.find(target, embed)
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

type Scan = Omit<Followed, 'text'> & { edits: Edit[] }

const NOTHING = { links: 0, left: 0, kept: [], written: [] }

/** The edits to the links of `masked`, which is `text` with its code blanked, between `start` and `end`. */
function scan(text: string, masked: string, m: Move, quoting: (at: number) => Quoting, start = 0, end = masked.length): Scan {
    const out: Scan = { edits: [], links: 0, left: 0, kept: [], written: [] }
    const part = masked.slice(start, end)
    if (!part.includes('[[')) return out
    const kept = new Set<string>()
    const written = new Set<string>()
    for (const hit of part.matchAll(LINK)) {
        const inner = hit[2]!
        const embed = hit[1] === '!'
        const { target: raw } = splitWikilinkInner(inner)
        const at = start + hit.index! + hit[1]!.length + 2
        // a name with code in it does not read as one
        if (!raw || text.slice(at, at + inner.length) !== inner) continue
        const q = quoting(at)
        const target = q.read(raw)
        const next = follow(target, embed, m)
        const name = next === null || next === target ? null : q.write(next)
        if (name === null) {
            if (next !== target) out.left++
            if (leadsElsewhere(target, embed, m)) kept.add(target)
            continue
        }
        const from = inner.slice(0, innerParts(inner).targetEnd).indexOf(raw)
        out.edits.push({ start: at + from, end: at + from + raw.length, text: name })
        out.links++
        written.add(next!)
    }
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
    const was = [...before.matchAll(LINK)]
    const now = [...after.matchAll(LINK)]
    if (was.length !== now.length) return false
    let [i, j] = [0, 0]
    for (const [k, a] of was.entries()) {
        const b = now[k]!
        if (before.slice(i, a.index) !== after.slice(j, b.index) || a[1] !== b[1]) return false
        const [one, two] = [splitWikilinkInner(a[2]!).target, splitWikilinkInner(b[2]!).target]
        const rest = (inner: string, target: string) => {
            const at = target ? inner.indexOf(target) : 0
            return `${inner.slice(0, at)}\0${inner.slice(at + target.length)}`
        }
        if (rest(a[2]!, one) !== rest(b[2]!, two)) return false
        if (one !== two && follow(one, a[1] === '!', m) !== two) return false
        i = a.index + a[0].length
        j = b.index + b[0].length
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

/** Above this many, the links of properties that cannot all be changed are not tried one by one. */
const TRIED_ALONE = 50

/** The edits among `edits` after which the properties of `text` read as before, but for the links. */
function safeEdits(text: string, data: Record<string, unknown> | null, edits: Edit[], m: Move): Edit[] {
    if (data === null) return []
    const isSafe = (some: Edit[]) => {
        const next = frontmatterOf(applyEdits(text, some)).data
        return next !== null && sameFollowed(data, next, m)
    }
    if (isSafe(edits)) return edits
    if (edits.length > TRIED_ALONE) return []
    return edits.reduce<Edit[]>((safe, e) => (isSafe([...safe, e]) ? [...safe, e] : safe), [])
}

/** Blocks whose text names a base or a note for the page to draw, and is no code to read. */
const DRAWN = /^\s*(query|live-graph|vega-lite)\b/

/** Where the text of each block that draws something from the vault starts and ends. */
function drawnBlocks(text: string): { start: number; end: number }[] {
    return fencesOf(text).filter(f => DRAWN.test(f.info))
}

const total = (scans: Scan[], text: string): Followed => ({
    text: applyEdits(text, scans.flatMap(s => s.edits).sort((a, b) => a.start - b.start)),
    links: scans.reduce((n, s) => n + s.links, 0),
    left: scans.reduce((n, s) => n + s.left, 0),
    kept: [...new Set(scans.flatMap(s => s.kept))],
    written: [...new Set(scans.flatMap(s => s.written))],
})

/** The links of a note followed: its properties, its text outside code, and the blocks that draw from the vault. A
 *  property's link is changed only when every other value still reads the same. `isConfig` for a text of a base's
 *  config, where a link may stand in an expression. */
export function followNote(text: string, m: Move, isConfig = false): Followed {
    if (!text.includes('[[')) return { text, ...NOTHING }
    const bom = text.startsWith('\uFEFF') ? 1 : 0
    const { block, data } = frontmatterOf(text)
    const head = bom + block.length
    const masked = text.slice(0, head) + blankCode(text.slice(head))
    const props = scan(text, masked, m, quotesOf(text), 0, head)
    if (props.edits.length) {
        const edits = safeEdits(text, data, props.edits, m)
        const lost = props.edits.length - edits.length
        Object.assign(props, { edits, links: props.links - lost, left: props.left + lost })
    }
    const body = scan(text, masked, m, isConfig ? quotesOf(text, false) : () => PLAIN, head)
    const drawn = drawnBlocks(text.slice(head)).map(q => scan(text, text, m, quotesOf(text), head + q.start, head + q.end))
    return total([props, body, ...drawn], text)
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

/** The links of a `.base.jsonl` followed, in its rows and in the notes its config names. Only a string
 *  that holds such a link is written again. */
export function followBase(text: string, m: Move): Followed {
    if (!text.includes('[[')) return { text, ...NOTHING }
    const found: Followed[] = []
    const lines = text.split('\n').map((whole, i) => {
        const bom = i === 0 && whole.startsWith('\uFEFF') ? '\uFEFF' : ''
        const line = whole.slice(bom.length)
        if (!line.includes('[[') || !isJson(line)) return whole
        return bom + mapStrings(line, (literal, end) => {
            const isKey = /^\s*:/.test(line.slice(end, end + 20))
            if (isKey || !literal.includes('[[')) return literal
            const f = followNote(JSON.parse(literal) as string, m, i === 0)
            found.push(f)
            return f.links ? JSON.stringify(f.text) : literal
        })
    })
    return {
        text: lines.join('\n'),
        links: found.reduce((n, f) => n + f.links, 0),
        left: found.reduce((n, f) => n + f.left, 0),
        kept: [...new Set(found.flatMap(f => f.kept))],
        written: [...new Set(found.flatMap(f => f.written))],
    }
}

function isJson(line: string): boolean {
    try {
        JSON.parse(line)
        return true
    } catch {
        return false
    }
}
