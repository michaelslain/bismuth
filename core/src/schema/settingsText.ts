// core/src/schema/settingsText.ts
// One-line edits of a sparse `.settings` text: where a setting's value sits, where its line would go, and
// the smallest change that sets or removes it, so comments and everything else stay as written. Every edit
// is applied and read back before it is handed out: one that would touch anything else is not. Pure.
import { isCollection, isMap, isNode, isScalar, parse, parseDocument, stringify, visit, type Document, type YAMLMap } from 'yaml'

export type TextEdit = { from: number; to: number; insert: string }

export type SettingSpot =
    /** Its line (0-based) and its value's range in the text. */
    | { found: true; line: number; valueFrom: number; valueTo: number }
    /** Where its line would go: after line `after` (-1 = the top), indented by `indent`, once the keys in
     *  `missing` (its own key last) exist. */
    | { found: false; after: number; indent: number; missing: string[] }

/** A parsed text, and which of its lines are the inside of a value that spans several (a block of text, a
 *  list written in brackets): never a key, a comment, or a place for a new line. */
type Read = { text: string; doc: Document; lines: string[]; inside: boolean[] }
let last: Read | null = null
function read(text: string): Read {
    if (last?.text === text) return last // one search asks about many settings of one text
    const doc = parseDocument(text)
    const lines = text.split('\n')
    const inside = lines.map(() => false)
    if (!doc.errors.length) {
        const starts = lineStarts(lines)
        visit(doc, {
            Node: (_, n) => {
                if (!n.range || !(isScalar(n) || (isCollection(n) && n.flow)) || n.range[1] <= n.range[0]) return
                const end = lineAt(starts, n.range[1] - 1)
                for (let i = lineAt(starts, n.range[0]) + 1; i <= end; i++) inside[i] = true
            },
        })
    }
    return (last = { text, doc, lines, inside })
}

const lineStarts = (lines: string[]): number[] => {
    let n = 0
    return lines.map(l => (n += l.length + 1) - l.length - 1)
}
function lineAt(starts: number[], pos: number): number {
    let i = starts.length - 1
    while (i > 0 && starts[i]! > pos) i--
    return i
}

const indentOf = (l: string) => l.match(/^ */)![0].length
const isText = (l: string) => /^\s*[^\s#]/.test(l) && !/^(---|\.\.\.)\s*$/.test(l)
const keyOf = (l: string) => l.match(/^ *(?:"([^"]+)"|'([^']+)'|([^\s#"'-][^:#]*?|-[^\s:]+)) *:(?=\s|$)/)

/** The value on a `key: value` line, without its trailing comment: `[from, to)` in the line. */
function valueRange(line: string): [number, number] {
    const m = keyOf(line)!
    const colon = m[0].length
    const rest = line.slice(colon)
    const lead = rest.match(/^\s*/)![0].length
    const quoted = rest.slice(lead).match(/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/)
    if (quoted) return [colon + lead, colon + lead + quoted[0].length]
    const hash = rest.search(/(^|\s)#/)
    const end = (hash < 0 ? rest : rest.slice(0, hash)).trimEnd().length
    return [colon + Math.min(lead, Math.max(end, 0)), colon + end]
}

/** Find `path` in a block-style yaml text, or where its line belongs. Null when a parent on the way is not
 *  a block section (`appearance: { … }`), so there is no line to point at. */
export function locateSetting(text: string, path: readonly string[]): SettingSpot | null {
    const { doc, lines, inside } = read(text)
    if (isMap(doc.contents) && doc.contents.flow) return null
    const holds = (i: number) => inside[i]! || isText(lines[i]!)
    const isKey = (i: number) => !inside[i] && isText(lines[i]!)
    let lo = 0
    let hi = lines.length
    const first = lines.findIndex((_, i) => isKey(i))
    let indent = first < 0 ? 0 : indentOf(lines[first]!)
    for (let d = 0; d < path.length; d++) {
        let hit = -1
        for (let i = lo; i < hi; i++) {
            const m = isKey(i) && indentOf(lines[i]!) === indent ? keyOf(lines[i]!) : null
            if (m && (m[1] ?? m[2] ?? m[3]) === path[d]) {
                hit = i
                break
            }
        }
        if (hit < 0) {
            let after = hi - 1
            while (after >= lo && !holds(after)) after--
            // an empty section: its first line goes right under its header
            return { found: false, after: after >= lo ? after : lo - 1, indent, missing: path.slice(d) }
        }
        const line = lines[hit]!
        const [from, to] = valueRange(line)
        if (d === path.length - 1) {
            // the value alone, without an anchor before it, wherever it is written
            const node = doc.errors.length ? undefined : doc.getIn([...path], true)
            if (isNode(node) && node.range && !(isCollection(node) && !node.flow) && node.range[1] > node.range[0])
                return { found: true, line: hit, valueFrom: node.range[0], valueTo: node.range[1] }
            const start = lineStarts(lines)[hit]!
            // `key:` with nothing after it: the value goes one space on
            return { found: true, line: hit, valueFrom: start + from, valueTo: start + to }
        }
        if (to > from) return null
        let end = hit + 1
        while (end < hi && (!isKey(end) || indentOf(lines[end]!) > indent)) end++
        const child = lines.find((_, i) => i > hit && i < end && isKey(i))
        if (child && /^ *- /.test(child)) return null
        indent = child ? indentOf(child) : indent + 2
        lo = hit + 1
        hi = end
    }
    return null
}

/** The first line of the setting on `line`, counting the comment written right above it. A comment that
 *  opens the file is about the file. */
export function lineWithComment(text: string, line: number): number {
    const { lines, inside } = read(text)
    let top = line
    while (top > 0 && !inside[top - 1] && /^\s*#/.test(lines[top - 1]!)) top--
    return top === 0 ? line : top
}

/** A setting's value as it is written on one line. */
export const settingText = (v: unknown): string =>
    v === undefined || v === null
        ? '""'
        : typeof v === 'object'
          ? stringify(v, { collectionStyle: 'flow', lineWidth: 0 }).trim()
          : stringify(v, { lineWidth: 0 }).trim()

/** The file as an object; null when it does not parse. */
export function parseSettingsText(text: string): Record<string, unknown> | null {
    try {
        const v: unknown = parse(text)
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
    } catch {
        return null
    }
}

const applyEdit = (text: string, e: TextEdit) => text.slice(0, e.from) + e.insert + text.slice(e.to)

/** `file` without `path`, and without the sections that leaves empty. */
function without(file: Record<string, unknown>, path: readonly string[]): string {
    const drop = (at: unknown, [key, ...rest]: readonly string[]): void => {
        if (!at || typeof at !== 'object' || key === undefined) return
        const map = at as Record<string, unknown>
        if (rest.length) drop(map[key], rest)
        const v = map[key]
        if (!rest.length || v === null || (v && typeof v === 'object' && !Object.keys(v).length)) delete map[key]
    }
    const copy = structuredClone(file)
    drop(copy, path)
    return JSON.stringify(copy)
}

/** `text` holds settings, or nothing: not a stray word, which reads as no settings at all. */
const isMapText = (text: string): boolean => {
    const { contents } = parseDocument(text)
    return contents === null || isMap(contents) || (isScalar(contents) && contents.value === null)
}

/** Whether `edit` leaves a file that parses, holds `value` at `path` (undefined = nothing), and is
 *  otherwise what it was. */
function safe(text: string, edit: TextEdit, path: readonly string[], value: unknown): boolean {
    const before = parseSettingsText(text)
    const out = applyEdit(text, edit)
    const after = parseSettingsText(out)
    if (!before || !after || !isMapText(out) || without(before, path) !== without(after, path)) return false
    const now = path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), after)
    return JSON.stringify(now ?? null) === JSON.stringify(value ?? null)
}

/** The edit that sets `path` to `value`. `before` names siblings a new line lands above, so it stays where
 *  it was shown. Null when the text does not parse, or is written in a way no edit of this one setting fits. */
export function setSettingEdit(
    text: string,
    path: readonly string[],
    value: unknown,
    before: readonly (readonly string[])[] = [],
): TextEdit | null {
    if (parseSettingsText(text) === null) return null
    const edit = lineEdit(text, path, value, before) ?? flowEdit(text, path, value)
    return edit && safe(text, edit, path, value) ? edit : null
}

function lineEdit(
    text: string,
    path: readonly string[],
    value: unknown,
    before: readonly (readonly string[])[],
): TextEdit | null {
    const spot = locateSetting(text, path)
    if (!spot) return null
    if (spot.found) {
        const { valueFrom: from, valueTo: to } = spot
        const gap = text[from - 1] === ':' ? ' ' : ''
        // a block of text ends with its own line break
        const end = to > from && text[to - 1] === '\n' ? '\n' : ''
        return { from, to, insert: gap + settingText(value) + end }
    }
    const { lines } = read(text)
    const starts = lineStarts(lines)
    if (spot.missing.length === 1)
        for (const id of before) {
            const next = locateSetting(text, id)
            if (!next?.found) continue
            const from = starts[lineWithComment(text, next.line)]!
            return {
                from,
                to: from,
                insert: `${' '.repeat(spot.indent)}${spot.missing[0]}: ${settingText(value)}\n`,
            }
        }
    const end = spot.missing.length - 1
    const block = spot.missing
        .map((k, i) => `${' '.repeat(spot.indent + i * 2)}${k}:${i === end ? ` ${settingText(value)}` : ''}`)
        .join('\n')
    if (spot.after < 0) return { from: 0, to: 0, insert: `${block}\n` }
    const at = starts[spot.after]! + lines[spot.after]!.length
    return { from: at, to: at, insert: `\n${block}` }
}

/** Setting `path` inside a section written on one line, `{ … }`, or one that says `null`. */
function flowEdit(text: string, path: readonly string[], value: unknown): TextEdit | null {
    const { doc } = read(text)
    for (let d = path.length; d >= 0; d--) {
        const node = d ? doc.getIn(path.slice(0, d), true) : doc.contents
        if (!isNode(node) || !node.range) continue
        const [from, to] = node.range
        // what is missing below `node`, as it is written between braces
        const rest = path.slice(d + 1).reduceRight<unknown>((v, k) => ({ [k]: v }), value)
        if (d === path.length) return to > from ? { from, to, insert: settingText(value) } : null
        if (isScalar(node) && node.value === null && to > from)
            return { from, to, insert: settingText({ [path[d]!]: rest }) }
        if (!isMap(node) || !node.flow) return null
        const pair = `${path[d]}: ${settingText(rest)}`
        const end = pairEnd(node, node.items.length - 1)
        if (end !== null) return { from: end, to: end, insert: `, ${pair}` }
        if (!text.slice(from, to).includes('#')) return { from, to, insert: `{ ${pair} }` }
        // only comments between the braces: they stay, above the new line
        const brace = text.lastIndexOf('}', to - 1)
        return { from: brace, to: brace, insert: `  ${pair}\n${text.slice(text.lastIndexOf('\n', brace) + 1, brace)}` }
    }
    return null
}

/** Where the `i`th pair of a map ends; null when there is none. */
function pairEnd(map: YAMLMap, i: number): number | null {
    const pair = map.items[i]
    const node = isNode(pair?.value) ? pair.value : pair?.key
    return isNode(node) && node.range ? node.range[1] : null
}

/** The line after the last one of the list or section written under the key on `line`. Blank lines and
 *  comments after it belong to what follows. */
function blockEnd(lines: string[], inside: boolean[], line: number): number {
    const indent = indentOf(lines[line]!)
    let end = line + 1
    for (let i = line + 1; i < lines.length; i++) {
        const l = lines[i]!
        if (!inside[i]) {
            if (!isText(l)) continue
            if (indentOf(l) < indent || (indentOf(l) === indent && !/^ *-( |$)/.test(l))) break
        }
        end = i + 1
    }
    return end
}

/** The edit that takes `path`'s line out (every line of its value), and its section's header when nothing is left to say under it.
 *  Null when the file does not hold it, or no edit takes out this one setting alone. */
export function removeSettingEdit(text: string, path: readonly string[]): TextEdit | null {
    const { doc, lines, inside } = read(text)
    if (doc.errors.length || !doc.hasIn([...path])) return null
    const spot = locateSetting(text, path)
    let edit: TextEdit | null = null
    if (spot?.found) {
        const starts = lineStarts(lines)
        let from = spot.line
        let to = Math.max(spot.line, lineAt(starts, spot.valueTo - 1)) + 1
        while (to < lines.length && inside[to]) to++
        const value = doc.getIn([...path], true)
        if (isCollection(value) && !value.flow) to = blockEnd(lines, inside, spot.line)
        // up through the headers: each goes when all it had was what is going
        for (let d = path.length - 1; d > 0; d--) {
            const head = locateSetting(text, path.slice(0, d))
            const map = doc.getIn(path.slice(0, d))
            if (!head?.found || !isMap(map) || map.items.length > 1) break
            const indent = indentOf(lines[head.line]!)
            let end = to
            while (end < lines.length && !lines[end]!.trim()) end++
            const commentBelow = /^\s*#/.test(lines[end] ?? '') && indentOf(lines[end]!) > indent
            const own = lines[head.line]!.slice(keyOf(lines[head.line]!)![0].length).trim()
            const commentAbove = head.line > 0 && /^\s*#/.test(lines[head.line - 1]!)
            if (lines.slice(head.line + 1, from).some(l => l.trim()) || commentBelow || own || commentAbove) break
            from = head.line
        }
        edit = { from: starts[from]!, to: to < lines.length ? starts[to]! : text.length, insert: '' }
    } else {
        const map = path.length > 1 ? doc.getIn(path.slice(0, -1)) : doc.contents
        if (!isMap(map) || !map.flow) return null
        const i = map.items.findIndex(p => (isScalar(p.key) ? String(p.key.value) : p.key) === path.at(-1))
        const startOf = (n: number) => (map.items[n]!.key as { range?: number[] }).range?.[0]
        const tail = i > 0 && i === map.items.length - 1 ? pairEnd(map as YAMLMap, i - 1) : null
        // the comma before the last one goes with it, unless a comment stands between
        const from = tail !== null && !text.slice(tail, startOf(i)).includes('#') ? tail : startOf(i)
        const end = pairEnd(map as YAMLMap, i)
        const next = i < map.items.length - 1 ? startOf(i + 1) : undefined
        let to = next ?? end
        // a comment before the next one is not this one's: only up to it
        if (next != null && end !== null && text.slice(end, next).includes('#'))
            to = end + text.slice(end, next).match(/^\s*,?[ \t]*(\n[ \t]*)?/)![0].length
        if (from != null && to != null) edit = { from, to, insert: '' }
    }
    return edit && safe(text, edit, path, undefined) ? edit : null
}

/** The dotted id each line of a block-style yaml text sets; null for a line that sets none (a list's own
 *  lines, comments, blanks). */
export function settingLineIds(text: string): (string | null)[] {
    const stack: { indent: number; key: string }[] = []
    let list = -1
    const { lines, inside } = read(text)
    return lines.map((l, i) => {
        if (inside[i] || !isText(l)) return null
        const indent = indentOf(l)
        const item = /^ *-( |$)/.test(l)
        if (list >= 0 && (indent > list || (item && indent === list))) return null
        list = -1
        if (item) {
            list = indent
            return null
        }
        const m = keyOf(l)
        if (!m) return null
        while (stack.length && stack.at(-1)!.indent >= indent) stack.pop()
        stack.push({ indent, key: (m[1] ?? m[2] ?? m[3])! })
        return stack.map(s => s.key).join('.')
    })
}
