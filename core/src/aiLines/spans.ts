// core/src/aiLines/spans.ts
// Which parts of a note an AI wrote, carried from one text of the note to the next. A ledger remembers a note
// as fingerprints of its lines and, for each line that holds something of the AI's, which characters. Reading it
// against the text of now finds those lines again, wherever they stand; a line it does not know is the person's.
// So a mark can only be lost by an edit nobody told of, never land on a line the person wrote.
//
// Pure: the app reads a ledger against the text in its editor with the same code. The ledger never holds the
// words, because a note can be hidden later.

/** Who wrote: a daemon run (`name` is the cron, page or button), a chat, or an agent that ran a `bismuth` command. */
export type AiSource = { by: 'daemon' | 'chat' | 'ai'; name?: string; at: string }
/** Characters `from`..`to` of a line, by `sources[source]`. */
export type LineSpan = [from: number, to: number, source: number]
export type Ledger = {
    v: 1
    /** The fingerprint of every line. */
    lines: string[]
    /** The AI's part of a line, by its index in `lines`. */
    spans: Record<number, LineSpan[]>
    /** The AI's lines that were taken out, by fingerprint, oldest first: cut to be pasted elsewhere, or brought back by an
     *  undo soon, they are still its. */
    gone?: GoneLine[]
    sources: AiSource[]
}
type GoneLine = [print: string, spans: LineSpan[], at: number]
const MAX_GONE = 200
const GONE_MS = 60 * 60_000

/** A line that is the AI's. `line` counts from 1. */
export type AiLine = { line: number; source: AiSource }

/** The author of each character of a line: an index in the sources, or -1 for the person. */
type Authors = Int32Array

const PERSON = -1

/** 53 bits of a line (cyrb53): short, and the same in a browser and on the server. */
export function printLine(text: string): string {
    let a = 0xdeadbeef
    let b = 0x41c6ce57
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i)
        a = Math.imul(a ^ c, 2654435761)
        b = Math.imul(b ^ c, 1597334677)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

const linesOf = (text: string): string[] => text.split(/\r?\n/)
const isBlank = (text: string): boolean => text.trim() === ''

/** Edits looked for before two texts count as unlike and are matched more coarsely. */
const MAX_EDITS = 1000

/** Pairs of equal items of `a` and `b`, both in order: the longest such run of pairs (Myers), or in two texts that are
 *  very unlike each item of `b` with the next free equal one of `a`. */
export function matchInOrder(a: readonly string[], b: readonly string[]): [number, number][] {
    const out: [number, number][] = []
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) out.push([start, start++])
    let endA = a.length
    let endB = b.length
    const tail: [number, number][] = []
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) tail.push([--endA, --endB])
    const n = endA - start
    const m = endB - start
    if (n > 0 && m > 0) {
        const max = Math.min(n + m, MAX_EDITS)
        const mid = max + 1
        const far = new Int32Array(2 * max + 3)
        const trace: Int32Array[] = []
        let found = false
        for (let d = 0; d <= max && !found; d++) {
            trace.push(far.slice(mid - d - 1, mid + d + 2))
            for (let k = -d; k <= d; k += 2) {
                let x = k === -d || (k !== d && far[mid + k - 1]! < far[mid + k + 1]!) ? far[mid + k + 1]! : far[mid + k - 1]! + 1
                while (x < n && x - k < m && a[start + x] === b[start + x - k]) x++
                far[mid + k] = x
                if (x >= n && x - k >= m) {
                    found = true
                    break
                }
            }
        }
        if (found) {
            const middle: [number, number][] = []
            let x = n
            let y = m
            for (let d = trace.length - 1; d >= 0; d--) {
                const was = trace[d]!
                const at = (k: number) => was[k + d + 1]!
                const k = x - y
                const from = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
                const px = d === 0 ? 0 : at(from)
                const py = d === 0 ? 0 : px - from
                while (x > px && y > py) middle.push([start + --x, start + --y])
                x = px
                y = py
            }
            out.push(...middle.reverse())
        } else {
            const places = new Map<string, number[]>()
            for (let i = start; i < endA; i++) places.get(a[i]!)?.push(i) ?? places.set(a[i]!, [i])
            // `last` only grows, so each item's places are walked once
            const walked = new Map<string, number>()
            let last = -1
            for (let j = start; j < endB; j++) {
                const all = places.get(b[j]!)
                if (!all) continue
                let k = walked.get(b[j]!) ?? 0
                while (k < all.length && all[k]! <= last) k++
                walked.set(b[j]!, k)
                if (k < all.length) out.push([(last = all[k]!), j])
            }
        }
    }
    return [...out, ...tail.reverse()]
}

/** For each of `now`, the index of the one of `was` it is: matched in order, then one that was moved. */
function sameLines(was: readonly string[], now: readonly string[], isBlankNow: (i: number) => boolean): Int32Array {
    const from = new Int32Array(now.length).fill(-1)
    const free = new Set(was.keys())
    for (const [i, j] of matchInOrder(was, now)) {
        from[j] = i
        free.delete(i)
    }
    const moved = new Map<string, number[]>()
    for (const i of free) moved.get(was[i]!)?.push(i) ?? moved.set(was[i]!, [i])
    for (let j = 0; j < now.length; j++) if (from[j] === -1 && !isBlankNow(j)) from[j] = moved.get(now[j]!)?.shift() ?? -1
    return from
}

const nobody = (length: number): Authors => new Int32Array(length).fill(PERSON)

function authorsOf(spans: readonly LineSpan[] | undefined, length: number): Authors {
    const out = nobody(length)
    for (const [from, to, source] of spans ?? []) {
        if (from >= length) break
        out.fill(source, from, Math.min(to, length))
    }
    return out
}

function spansOf(line: Authors): LineSpan[] {
    const out: LineSpan[] = []
    for (let i = 0; i < line.length; ) {
        const by = line[i]!
        const from = i
        while (i < line.length && line[i] === by) i++
        if (by !== PERSON) out.push([from, i, by])
    }
    return out
}

/** Who wrote each character of `text`, as far as the ledger knows its lines. */
function read(ledger: Ledger | null, text: string): Authors[] {
    const lines = linesOf(text)
    if (!ledger) return lines.map(l => nobody(l.length))
    const prints = lines.map(printLine)
    const from = sameLines(ledger.lines, prints, i => isBlank(lines[i]!))
    const since = Date.now() - GONE_MS
    const gone = new Map((ledger.gone ?? []).flatMap(([print, spans, at]) => (at > since ? [[print, spans]] : [])))
    return lines.map((l, i) => authorsOf(from[i] === -1 ? gone.get(prints[i]!) : ledger.spans[from[i]!], l.length))
}

/** What stands before the words of a line: quote bars, a bullet or a number, a checkbox, heading marks. */
const LEAD = /^\s*(?:>\s?)*\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[.\]\s+)?(?:#{1,6}\s+)?/
export const leadOf = (line: string): number => LEAD.exec(line)![0].length
/** The words of a line without its lead; '' for a line with no letter or digit there. */
const wordsOf = (line: string): string => {
    const text = line.slice(leadOf(line)).trimEnd()
    return /[\p{L}\p{N}]/u.test(text) ? text : ''
}

/** What of a line says who wrote it: its letters and digits, but for those of a task's `[done …]` and other fields and of
 *  where a link leads. A line with none counts by all it shows. */
const UNSAID = /(?<!\[)\[[a-z][a-z-]*(?:\s[^[\]]*)?\](?!\()|\[\[[^\]|]*\||\]\([^)]*\)/gi
export function saidIn(line: string): Uint8Array {
    const out = new Uint8Array(line.length)
    let isAny = false
    const mark = (pattern: RegExp, value: number) => {
        for (const m of line.matchAll(pattern)) {
            out.fill(value, m.index, m.index + m[0].length)
            isAny ||= value === 1
        }
    }
    mark(/[\p{L}\p{N}]+/gu, 1)
    if (isAny) mark(UNSAID, 0)
    if (!out.includes(1)) mark(/\S+/g, 1)
    return out
}

/** Whether a line is told from others by what it says, so that one like it later is that line come back. */
export const isTelling = (line: string): boolean => !/^\s*#{1,6}\s/.test(line) && /\S\s+\S/.test(wordsOf(line)) && saidIn(line).reduce((a, b) => a + b, 0) >= 8

const words = (text: string): string[] => text.match(/[\p{L}\p{N}\p{M}_]+|\s+|[^\p{L}\p{N}\p{M}_\s]/gu) ?? []

/** The authors of `after`, made of `before`: what stayed keeps its author, what is new is by `writer`. */
function carry(before: string, was: Authors[], after: string, writer: number): Authors[] {
    const old = linesOf(before)
    const now = linesOf(after)
    const from = sameLines(old, now, i => isBlank(now[i]!))
    const out: Authors[] = now.map((l, i) => (from[i] === -1 ? new Int32Array(l.length).fill(writer) : was[from[i]!]!))
    const used = new Set(from)
    // the same words behind another bullet, checkbox or indent, wherever they stand
    const bare = new Map<string, number[]>()
    old.forEach((l, i) => {
        const key = used.has(i) ? '' : wordsOf(l)
        if (key) bare.get(key)?.push(i) ?? bare.set(key, [i])
    })
    now.forEach((l, j) => {
        const i = from[j] === -1 ? bare.get(wordsOf(l))?.shift() : undefined
        if (i === undefined) return
        const words = wordsOf(l).length
        from[j] = i
        used.add(i)
        const [lead, oldLead] = [leadOf(l), leadOf(old[i]!)]
        out[j] = new Int32Array(l.length).fill(writer)
        out[j]!.set(was[i]!.subarray(oldLead, oldLead + words), lead)
        if (l.slice(0, lead) === old[i]!.slice(0, oldLead)) out[j]!.set(was[i]!.subarray(0, oldLead))
    })
    // the other lines that changed, word by word, each run of them against the old lines that stood there
    for (let j = 0, i = 0; j < now.length; ) {
        if (from[j] !== -1) {
            i = Math.max(i, from[j++]! + 1)
            continue
        }
        const j0 = j
        while (j < now.length && from[j] === -1) j++
        const i0 = i
        while (i < old.length && !used.has(i)) i++
        if (i === i0) continue
        const oldText = old.slice(i0, i).join('\n')
        const newText = now.slice(j0, j).join('\n')
        const flat = (lines: readonly Authors[]) => {
            const all = nobody(lines.reduce((n, l) => n + l.length + 1, -1))
            let at = 0
            for (const l of lines) {
                all.set(l, at)
                at += l.length + 1
            }
            return all
        }
        const oldAuthors = flat(was.slice(i0, i))
        const newAuthors = flat(out.slice(j0, j))
        const [a, b] = [words(oldText), words(newText)]
        const starts = (list: string[]) => {
            let at = 0
            return list.map(w => (at += w.length) - w.length)
        }
        const [sa, sb] = [starts(a), starts(b)]
        for (const [x, y] of matchInOrder(a, b)) newAuthors.set(oldAuthors.subarray(sa[x]!, sa[x]! + a[x]!.length), sb[y]!)
        let at = 0
        for (let n = j0; n < j; n++) {
            out[n] = newAuthors.slice(at, at + now[n]!.length)
            at += now[n]!.length + 1
        }
    }
    return out
}

/** The ledger of `text`, or null when there is nothing of the AI's to know of. Sources nothing uses go. */
function write(text: string, authors: Authors[], sources: readonly AiSource[], gone: readonly GoneLine[]): Ledger | null {
    const lines = linesOf(text)
    const kept = new Map<number, number>()
    const place = (source: number) => kept.get(source) ?? (kept.set(source, kept.size), kept.size - 1)
    const spans: Ledger['spans'] = {}
    authors.forEach((line, n) => {
        // a space alone is nobody's: two sentences share many
        const own = spansOf(line).filter(([from, to]) => !isBlank(lines[n]!.slice(from, to)))
        if (own.length > 0) spans[n] = own.map(([from, to, by]) => [from, to, place(by)])
    })
    const prints = lines.map(printLine)
    const here = new Set(prints)
    const since = Date.now() - GONE_MS
    const left = gone.filter(([print, , at]) => !here.has(print) && at > since).slice(-MAX_GONE)
    const goneNow = left.map(([print, own, at]): GoneLine => [print, own.map(([from, to, by]) => [from, to, place(by)]), at])
    if (kept.size === 0) return null
    return { v: 1, lines: prints, spans, ...(goneNow.length > 0 && { gone: goneNow }), sources: [...kept.keys()].map(i => sources[i]!) }
}

/** The lines the ledger knows as gone, and the AI's of `before`; {@link write} leaves out what is still there. */
function goneOf(ledger: Ledger | null, before: string, authors: readonly Authors[]): GoneLine[] {
    const lines = linesOf(before)
    const own = authors.flatMap((line, n): GoneLine[] => {
        if (!line.some(by => by !== PERSON) || !isTelling(lines[n]!)) return []
        return [[printLine(lines[n]!), spansOf(line), Date.now()]]
    })
    const again = new Set(own.map(([print]) => print))
    return [...(ledger?.gone ?? []).filter(([print]) => !again.has(print)), ...own]
}

/**
 * The ledger once `before` was made `after`, by `ai`, or by the person when that is null. `now` is the text of the note
 * where it has gone on since: a run is written down when it ends. What is marked already stays, so the same write told
 * twice changes nothing, but that a daemon run or a chat names itself on what one of its commands wrote.
 */
export function advance(ledger: Ledger | null, before: string, after: string, ai: AiSource | null, now = after): Ledger | null {
    if (!ledger && !ai) return null
    const sources = [...(ledger?.sources ?? []), ...(ai ? [ai] : [])]
    const writer = ai ? sources.length - 1 : PERSON
    const was = read(ledger, before)
    let authors = carry(before, was, after, writer)
    if (now !== after) authors = carry(after, authors, now, PERSON)
    read(ledger, now).forEach((known, n) =>
        known.forEach((by, i) => {
            if (by === PERSON) return
            const isNamed = ai && authors[n]![i] === writer && ai.by !== 'ai' && sources[by]!.by === 'ai'
            if (!isNamed) authors[n]![i] = by
        }),
    )
    return write(now, authors, sources, goneOf(ledger, before, was))
}

/** The lines of `text` the AI wrote: more than half of what they say ({@link saidIn}). */
export function aiLinesOf(ledger: Ledger | null, text: string): AiLine[] {
    if (!ledger) return []
    const lines = linesOf(text)
    return read(ledger, text).flatMap((authors, n) => {
        if (!authors.some(a => a !== PERSON)) return []
        const by = new Map<number, number>()
        const said = saidIn(lines[n]!)
        let all = 0
        for (let i = 0; i < authors.length; i++) {
            if (!said[i]) continue
            all++
            if (authors[i] !== PERSON) by.set(authors[i]!, (by.get(authors[i]!) ?? 0) + 1)
        }
        const ai = [...by.values()].reduce((a, b) => a + b, 0)
        if (ai * 2 <= all) return []
        const [source] = [...by].reduce((a, b) => (b[1] > a[1] ? b : a))
        return [{ line: n + 1, source: ledger.sources[source]! }]
    })
}

/** The AI's characters of `text`, as offsets in it, for an editor that carries them through what is typed. */
export function aiSpansOf(ledger: Ledger | null, text: string): { from: number; to: number; source: AiSource }[] {
    if (!ledger) return []
    const starts = [0]
    for (const m of text.matchAll(/\n/g)) starts.push(m.index + 1)
    return read(ledger, text).flatMap((authors, n) => {
        const out: { from: number; to: number; source: AiSource }[] = []
        for (let i = 0; i < authors.length; ) {
            const by = authors[i]!
            const from = i
            while (i < authors.length && authors[i] === by) i++
            if (by !== PERSON) out.push({ from: starts[n]! + from, to: starts[n]! + i, source: ledger.sources[by]! })
        }
        return out
    })
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/** In order and apart, so reading them costs no more than the line is long. */
const areSpans = (own: unknown, sources: number): boolean => {
    let end = 0
    return (
        Array.isArray(own) &&
        own.every(s => {
            const isOne = Array.isArray(s) && s.length === 3 && s.every(isCount) && s[0]! >= end && s[0]! < s[1]! && s[2]! < sources
            if (isOne) end = s[1]!
            return isOne
        })
    )
}

const isGone = (gone: unknown, sources: number): boolean =>
    gone === undefined ||
    (Array.isArray(gone) && gone.length <= MAX_GONE && gone.every(g => Array.isArray(g) && typeof g[0] === 'string' && areSpans(g[1], sources) && isCount(g[2])))

/** A ledger read back, or null for anything that is not one. */
export function parseLedger(raw: string): Ledger | null {
    try {
        const o = JSON.parse(raw) as Ledger
        const isOne =
            o?.v === 1 &&
            Array.isArray(o.lines) &&
            Array.isArray(o.sources) &&
            o.sources.every(s => ['daemon', 'chat', 'ai'].includes(s?.by) && typeof s.at === 'string') &&
            typeof o.spans === 'object' &&
            Object.values(o.spans).every(own => areSpans(own, o.sources.length))
        return isOne && isGone(o.gone, o.sources.length) ? o : null
    } catch {
        return null
    }
}

/** The ledger with nothing of the lines `lines` of `text`, counted from 1, marked any more, or of any line. Null when no
 *  mark is left. The lines that were taken out are forgotten, since one can be an earlier wording of a cleared line. */
export function clearLines(ledger: Ledger | null, text: string, lines?: readonly number[]): Ledger | null {
    if (!ledger || !lines) return null
    const authors = read(ledger, text)
    for (const n of lines) authors[n - 1]?.fill(PERSON)
    return write(text, authors, ledger.sources, [])
}
