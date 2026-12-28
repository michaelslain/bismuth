// Rewrites the rows of a markdown base by editing its text, so a row nobody touched keeps its bytes:
// its comments, its number spellings (`007`, `1.50`) and its layout. The YAML parser says where each
// row and field starts and ends; only a changed field and a new row are written fresh.
import { isAlias, isMap, isScalar, isSeq, stringify, YAMLParseError, type Node, type Pair, type YAMLMap, type YAMLSeq } from 'yaml'
import { createError } from '../error'
import { isRecord } from '../isRecord'
import { rowKey } from './rowKey'
import { looksLikeTable, orderedNote, parseListSource, readBody, type ListSource } from './rows'
import { tableCellTexts } from './table'

type Note = Record<string, unknown>

/** A row to write: its content, and the position it was read from (absent for a new row). */
export type RowOut = { note: Note; from?: number }

type Comment = { offset: number; source: string }

/** Marks the end of a kept `|+` value, which would read any blank line after it as its own. */
const OPEN_END = '\0'

/** A value as YAML that reads the same whatever follows it: text ending in blank lines is quoted. */
function yamlOf(value: unknown): string {
    const options = { aliasDuplicateObjects: false }
    const text = stringify(value, options)
    return /[|>]\d*\+/.test(text)
        ? stringify(value, { ...options, blockQuote: false, doubleQuotedMinMultiLineLength: Infinity, lineWidth: 0 })
        : text
}

/** Thrown for a layout this module cannot edit without losing something. */
class Unsafe extends Error {}

const lineStart = (src: string, at: number) => src.lastIndexOf('\n', at - 1) + 1

/** The start of the line after the one `at` is on; `at` itself when it already starts a line. */
function lineEnd(src: string, at: number): number {
    if (at > 0 && src[at - 1] === '\n') return at
    const nl = src.indexOf('\n', at)
    return nl === -1 ? src.length : nl + 1
}

function closed(text: string, eol: string): string {
    if (text.endsWith(OPEN_END)) return closed(text.slice(0, -1), eol) + OPEN_END
    return text === '' || text.endsWith('\n') ? text : text + eol
}

const indented = (text: string, pad: string) => text.replace(/\n(?=[^\r\n])/g, `\n${pad}`)

/** Every comment under a source token of the parser. */
function commentsOf(token: unknown, out: Comment[] = []): Comment[] {
    if (Array.isArray(token)) for (const t of token) commentsOf(t, out)
    else if (isRecord(token)) {
        if (token.type === 'comment') out.push(token as Comment)
        for (const part of ['start', 'props', 'key', 'sep', 'value', 'items', 'end']) commentsOf(token[part], out)
    }
    return out
}

/** Where a node's own text ends, comments and blank lines after it left out. */
function endOf(node: unknown): number {
    if ((isMap(node) || isSeq(node)) && !node.flow && node.items.length) {
        const last = node.items[node.items.length - 1]
        return isMap(node) ? fieldEnd(last as Pair) : endOf(last)
    }
    return (node as Node | null)?.range?.[1] ?? 0
}

/** Whether a node has or uses an anchor. */
function usesAnchor(node: unknown): boolean {
    if (isAlias(node) || (node as Node & { anchor?: string } | null)?.anchor) return true
    if (isMap(node)) return node.items.some(p => usesAnchor(p.key) || usesAnchor(p.value))
    return isSeq(node) && node.items.some(usesAnchor)
}

/** `OPEN_END` when a node ends in a `|+` value and nothing but blank lines follow it up to `to`. */
function endMark(src: string, node: unknown, to: number): string {
    if ((isMap(node) || isSeq(node)) && !node.flow) {
        const last = node.items[node.items.length - 1]
        return endMark(src, isMap(node) ? (last as Pair | undefined)?.value : last, to)
    }
    const block = isScalar(node) && (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED')
    if (!block || !/^[|>]\d*\+/.test(src.slice(node.range![0], node.range![0] + 4))) return ''
    return src.slice(node.range![1], to).trim() === '' ? OPEN_END : ''
}

const fieldEnd = (pair: Pair) => Math.max(endOf(pair.key), endOf(pair.value))

/** A new row as list text, ending in a newline. */
const newEntry = (note: Note, order?: string[]) => yamlOf([orderedNote(note, order)])

/** One field as text at no indent. `raw` is the value's own spelling, when it has one to keep. */
function fieldText(key: string, value: unknown, raw?: string): string {
    if (raw === undefined) return yamlOf(Object.fromEntries([[key, value]]))
    const lead = yamlOf(Object.fromEntries([[key, 0]])).slice(0, -2)
    return `${raw.startsWith('\n') ? lead.trimEnd() : lead}${raw}\n`
}

const entryOf = (fields: string[]) => (fields.length ? `- ${indented(fields.join(''), '  ')}` : '- {}\n')

/** A pipe table's rows as list text; a number keeps the spelling of its cell. */
function listOfTable(body: string, order?: string[]): string {
    const { rows } = readBody(body, { name: '', path: '' }, 1)
    const cells = tableCellTexts(body)
    return rows
        .map((r, i) =>
            entryOf(
                Object.entries(orderedNote(r.note, order)).map(([k, v]) =>
                    fieldText(k, v, typeof v === 'number' ? cells[i]?.[k] : undefined),
                ),
            ),
        )
        .join('')
}

/** The text a flow list starts after, less a tag or an anchor on its line. */
const beforeFlow = (src: string, from: number) => {
    const at = lineStart(src, from)
    return src.slice(0, src.slice(at, from).trim() === '' ? from : at)
}

const commentLines = (comments: Comment[], pad: string, eol: string) =>
    comments.map(c => pad + c.source.trimEnd() + eol).join('')

/** `[{...}, {...}]` as one entry per line, each with its own text; a comment between two moves above
 *  the list. */
function listOfFlow(src: string, seq: YAMLSeq): string {
    const [from, to] = seq.range!
    const items = seq.items as Node[]
    const outside = commentsOf(seq.srcToken).filter(
        c => !items.some(n => n.range && c.offset >= n.range[0] && c.offset < n.range[1]),
    )
    const textOf = (n: Node & { anchor?: string }) => {
        const [start, end] = n.range!
        return src.slice(n.anchor ? src.lastIndexOf(`&${n.anchor}`, start) : start, end)
    }
    const list = items.map(n => `- ${indented(textOf(n), '  ')}\n`).join('')
    const lead = beforeFlow(src, from)
    return (outside.length ? closed(lead, '\n') : lead) + commentLines(outside, '', '\n') + list + src.slice(to).replace(/^[ \t]*\r?\n/, '')
}

/** The fields of `note` that hold something, its undefined ones being absent. */
const fieldsOf = (note: Note) => Object.keys(note).filter(k => note[k] !== undefined)

/** Whether a number in a node is written in a way its value does not give back: `007`, `1.50`. */
function hasSpelledNumber(src: string, node: unknown): boolean {
    if (isMap(node)) return node.items.some(p => hasSpelledNumber(src, p.value))
    if (isSeq(node)) return node.items.some(n => hasSpelledNumber(src, n))
    return isScalar(node) && typeof node.value === 'number' && src.slice(node.range![0], node.range![1]) !== String(node.value)
}

/** A block list or map as it stands on its own lines, moved to an indent of two. */
function blockText(src: string, node: Node): string | undefined {
    const from = lineStart(src, node.range![0])
    const pad = src.slice(from, node.range![0])
    const lines = src.slice(from, endOf(node)).split(/\r?\n/)
    if (pad.trim() || !lines.every(l => !l.trim() || l.startsWith(pad))) return undefined
    return '\n' + lines.map(l => (l.startsWith(pad) ? `  ${l.slice(pad.length)}` : '')).join('\n')
}

type Entry = { gap: string; from: number; to: number; item: unknown; old: Note }

/** The text of a row whose layout is not one field per line: `- { id: 007, title: One }`. An
 *  unchanged value keeps its spelling; a comment outside those moves above the row. `anchors` says
 *  whether a kept value may name one. */
function respelledEntry(
    src: string,
    { item, old, from, to }: Entry,
    note: Note,
    comments: Comment[],
    pad: string,
    eol: string,
    anchors: boolean,
): string {
    const kept: [number, number][] = []
    const nodes = new Map(isMap(item) ? item.items.map(p => [String((p.key as Node)?.toJSON()), p.value as Node | null]) : [])
    const keep = (k: string): string | undefined => {
        const node = nodes.get(k)
        const block = (isMap(node) || isSeq(node)) && !node.flow
        const whole = isScalar(node) ? !node.type?.startsWith('BLOCK') : isMap(node) || isSeq(node)
        if (!whole || !node?.range || node.tag || rowKey(old[k]) !== rowKey(note[k])) return undefined
        const end = block ? endOf(node) : node.range[1]
        const text = block ? blockText(src, node) : src.slice(node.range[0], end)
        if (text === undefined && anchors && hasSpelledNumber(src, node)) throw new Unsafe()
        if (!text || (!anchors && usesAnchor(node))) return undefined
        kept.push([node.range[0], end])
        return block ? text : indented(text.replace(/\r\n/g, '\n'), '  ')
    }
    const keys = [...new Set([...Object.keys(old), ...Object.keys(note)])].filter(
        k => Object.hasOwn(note, k) && note[k] !== undefined,
    )
    const text = Array.isArray(note) ? newEntry(note) : entryOf(keys.map(k => fieldText(k, note[k], keep(k))))
    const lifted = comments.filter(
        c => c.offset >= from && c.offset < to && !kept.some(([a, b]) => c.offset >= a && c.offset < b),
    )
    return commentLines(lifted, pad, eol) + (pad + indented(text, pad)).replace(/\n/g, eol)
}

/** The text of a row written one field per line, with only the fields that differ rewritten. Null
 *  when it is laid out some other way. */
function editedEntry(
    src: string,
    item: unknown,
    [from, to]: [number, number],
    old: Note,
    note: Note,
    comments: Comment[],
    eol: string,
    anchors: boolean,
): string | null {
    if (!isMap(item) || item.flow || !item.items.length) return null
    const pairs = (item as YAMLMap<unknown, unknown>).items
    if (!pairs.every(p => isScalar(p.key) && p.key.range)) return null
    const keyAt = pairs.map(p => (p.key as Node).range![0])
    const col = keyAt[0] - lineStart(src, keyAt[0])
    const pad = ' '.repeat(col)
    const onDash = lineStart(src, keyAt[0]) === from
    const plainLayout = keyAt.every((at, i) => {
        const before = src.slice(lineStart(src, at), at)
        return i === 0 && onDash ? /^ *- +$/.test(before) && before.length === col : before === pad
    })
    const names = pairs.map(p => String((p.key as Node).toJSON() ?? ''))
    if (!plainLayout || names.length !== Object.keys(old).length || !names.every(k => Object.hasOwn(old, k))) return null

    const starts = keyAt.map((at, i) => (i === 0 && onDash ? at : lineStart(src, at)))
    const ends = pairs.map(p => lineEnd(src, fieldEnd(p)))
    const wanted = new Set(fieldsOf(note))
    let out = ''
    pairs.forEach((pair, i) => {
        const text = (i === 0 && onDash ? pad : '') + src.slice(starts[i], ends[i])
        const between = src.slice(ends[i], starts[i + 1] ?? to)
        if (wanted.has(names[i])) {
            const same = (anchors || !usesAnchor(pair.value)) && rowKey(note[names[i]]) === rowKey(old[names[i]])
            out = closed(out, eol) + (same ? text + endMark(src, pair.value, ends[i]) : replacedField(src, pair, ends[i], note[names[i]], pad, comments, eol))
        }
        if (between) out = closed(out, eol) + between
    })
    for (const k of wanted)
        if (!Object.hasOwn(old, k))
            out = closed(out, eol) + pad + indented(fieldText(k, note[k]), pad).replace(/\n/g, eol)
    if (!wanted.size) return null
    if (!onDash) return src.slice(from, starts[0]) + out
    const lead = src.slice(from, keyAt[0])
    return out.startsWith(pad) && !/[\s#]/.test(out[col] ?? ' ')
        ? lead + out.slice(col)
        : lead.trimEnd() + eol + out
}

/** One field with a new value. A comment after a one-line value stays there; one inside a longer
 *  value moves above the field. */
function replacedField(
    src: string,
    pair: Pair<unknown, unknown>,
    end: number,
    value: unknown,
    pad: string,
    comments: Comment[],
    eol: string,
): string {
    const [keyFrom, keyTo] = (pair.key as Node).range!
    const key = src.slice(keyFrom, keyTo)
    // ` 5\n`, ` |-\n  text\n` or `\n  - a\n`
    const fresh = yamlOf({ k: value }).slice(2)
    const range = (pair.value as Node | null)?.range
    if (range && fresh.indexOf('\n') === fresh.length - 1) {
        const sep = src.slice(keyTo, range[0])
        const after = src.slice(range[1], end)
        const oneLine = !src.slice(range[0], range[1]).includes('\n')
        if (oneLine && /^ *: *$/.test(sep) && /^(?:\s+#.*|\s*)$/.test(after.trimEnd()))
            return pad + key + (sep.endsWith(' ') ? sep : `${sep} `) + fresh.slice(1, -1) + after
    }
    const lifted = comments.filter(c => c.offset >= keyFrom && c.offset < end)
    return commentLines(lifted, pad, eol) + pad + key + ':' + indented(fresh, pad).replace(/\n/g, eol)
}

/** The end of the row starting at `dash`: its text, then the comments indented under it. */
function entryEnd(src: string, item: unknown, dash: number, limit: number): number {
    const col = dash - lineStart(src, dash)
    let end = Math.min(lineEnd(src, Math.max(endOf(item), dash + 1)), limit)
    for (let at = end; at < limit; ) {
        const next = lineEnd(src, at + 1)
        const line = src.slice(at, next)
        const indent = line.search(/\S/)
        if (indent >= 0) {
            if (line[indent] !== '#' || indent <= col) break
            end = next
        }
        at = next
    }
    return end
}

/** `respell` writes each value with an anchor anew, so no row uses an anchor of another. */
function edited(body: string, rows: RowOut[], order: string[] | undefined, respell: boolean, list?: ListSource): string {
    const eol = /\r\n/.test(body) ? '\r\n' : '\n'
    const fresh = (note: Note, pad = '') => (pad + indented(newEntry(note, order), pad)).replace(/\n/g, eol)
    if (looksLikeTable(body.trim())) return edited(`\n${listOfTable(body, order)}`, rows, order, respell)

    const { doc, src, before, after } = list ?? parseListSource(body, true)
    const seq = doc.contents as unknown
    if (!isSeq(seq)) {
        // Nothing but comments, or nothing at all.
        const added = rows.map(r => fresh(r.note)).join('')
        return body.trim() === '' ? (added && eol + added) : closed(body, eol) + added
    }
    if (seq.flow) {
        if (seq.items.length) return edited(before + listOfFlow(src, seq as YAMLSeq) + after, rows, order, respell)
        const [from, to] = seq.range!
        const added = rows.map(r => fresh(r.note)).join('')
        if (!rows.length) return body
        const inside = commentLines(commentsOf(seq.srcToken), '', eol)
        return before + closed(beforeFlow(src, from), eol) + inside + added + src.slice(to).replace(/^[ \t]*\r?\n/, '') + after
    }

    const token = seq.srcToken as unknown as { items: { start: { type: string; offset: number }[] }[] }
    const dashes = token.items.flatMap(it => it.start.filter(t => t.type === 'seq-item-ind').map(t => t.offset))
    let values: unknown[]
    try {
        values = doc.toJS() as unknown[]
        JSON.stringify(values)
    } catch {
        throw new Unsafe() // an anchor inside itself, or one that is not there
    }
    if (dashes.length !== seq.items.length || values.length !== dashes.length) throw new Unsafe()
    if (!dashes.every(d => /^ *$/.test(src.slice(lineStart(src, d), d)))) throw new Unsafe()
    const pad = ' '.repeat(dashes[0] - lineStart(src, dashes[0]))
    const comments = commentsOf(seq.srcToken)

    // The list as its rows and the text between them. An empty entry (`-`) is no row: it is text.
    const entries: Entry[] = []
    let read = 0
    seq.items.forEach((item, i) => {
        const old = values[i]
        if (old === null || typeof old !== 'object') return
        const from = lineStart(src, dashes[i])
        const limit = i + 1 < dashes.length ? lineStart(src, dashes[i + 1]) : src.length
        const to = entryEnd(src, item, dashes[i], limit)
        entries.push({ gap: src.slice(read, from), from, to, item, old: old as Note })
        read = to
    })
    let tail = src.slice(read)
    if (!entries.length) return before + closed(src, eol) + rows.map(r => fresh(r.note, pad)).join('') + after

    // Text above the first row stays on top. Text above another row moves with it, and outlives it.
    const head = entries[0].gap
    entries[0].gap = ''
    const kept = new Set(rows.map(r => r.from))
    let orphan = ''
    entries.forEach((e, i) => {
        if (kept.has(i)) {
            e.gap = orphan + e.gap
            orphan = ''
        } else if (e.gap.trim() !== '') orphan += e.gap
    })
    tail = orphan + tail

    let out = before + head
    const add = (text: string) => {
        if (text) out = closed(out, eol) + text
    }
    for (const { note, from } of rows) {
        const e = from === undefined ? undefined : entries[from]
        if (!e) {
            add(fresh(note, pad))
            continue
        }
        add(e.gap)
        e.gap = ''
        const anchored = respell && usesAnchor(e.item)
        if (!anchored && rowKey(e.old) === rowKey(note)) {
            add(src.slice(e.from, e.to) + endMark(src, e.item, e.to))
            continue
        }
        add(
            editedEntry(src, e.item, [e.from, e.to], e.old, note, comments, eol, !anchored) ??
                respelledEntry(src, e, note, comments, pad, eol, !anchored),
        )
    }
    add(tail + after)
    out = out.replace(/\0(?:[ \t]*\r?\n)*/g, '')
    return rows.length || out.trim() ? out : ''
}

/**
 * The body of a markdown base with `rows` for its rows. A row that is unchanged keeps its text byte
 * for byte, a changed one keeps the text of every field that is unchanged, and comments stay. A pipe
 * table becomes a list. The result is read back before it is returned: when it does not hold exactly
 * `rows` (an anchor another row uses was edited away), this throws and nothing is to be written.
 * With `mayRespell` the values with an anchor are written out instead, each comment kept.
 * `list` is `body` already parsed for an edit, when the caller has it.
 */
export function rewriteRowList(
    body: string,
    rows: RowOut[],
    columnOrder?: string[],
    { path = 'this base', list, mayRespell = false }: { path?: string; list?: ListSource; mayRespell?: boolean } = {},
): string {
    for (const respell of body.includes(OPEN_END) ? [] : mayRespell ? [false, true] : [false]) {
        try {
            const text = edited(body, rows, columnOrder, respell, list)
            const back = readBody(text, { name: '', path: '' }, 1)
            const same =
                !back.unread &&
                back.rows.length === rows.length &&
                back.rows.every((r, i) => rowKey(r.note) === rowKey(rows[i].note))
            if (same) return text
        } catch (e) {
            if (!(e instanceof Unsafe || e instanceof YAMLParseError)) throw e
        }
    }
    throw createError(
        'PARSE_ERROR',
        `${path}: this edit would change other rows, because of how the row list is written (another row may use a YAML anchor in this one), so no row was changed; edit the file as text`,
    )
}
