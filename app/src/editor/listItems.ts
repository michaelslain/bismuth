// app/src/editor/listItems.ts
//
// The lists of a markdown document, read line by line. The syntax tree is not used: it leaves out a
// numbered list indented under a wider parent marker, and it can lag behind a long document. Pure:
// no view, DOM or Solid imports.
import type { Text } from '@codemirror/state'
import { columnsIn } from './columnsDoc'
import { extractFrontmatterBoundary } from './frontmatterUtils'
import { fenceReader, opensFence } from './fences'

export type ListItem = {
    /** 1-based line of the marker. */
    line: number
    /** Where the item's own indentation starts: after the `>` marks of a quote. */
    indentFrom: number
    /** Where its marker starts: the bullet, or the first digit. */
    markerFrom: number
    /** The bullet, or the `.` or `)` after the number. */
    delimAt: number
    /** The column its marker starts at, and the one its text starts at. */
    column: number
    contentColumn: number
    /** Null for a bullet or a task. */
    number: number | null
    /** The item it is nested in. */
    parent: ListItem | null
    list: List
    /** Its place in `list.items`. */
    index: number
    /** Whether a blank line parts it from the item before it in the document. */
    afterBlank: boolean
}

export type List = { kind: string; items: ListItem[] }

const QUOTE = /^(?: {0,3}>[ \t]?)+/
const ITEM = /^([ \t]*)(?:([-+*])|(\d{1,9})([.)]))([ \t]+)(\S?)/
const MARKERS = /^(?:[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+)+/
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const MATH_FENCE = /^\s*\$\$\s*$/
/** Lines that end a paragraph above them without a blank line between: they never continue an item. */
const INTERRUPTS = /^[ \t]*(?:#{1,6}(?:[ \t]|$)|<[a-z!/])/i

const quoteDepth = (text: string) => QUOTE.exec(text)?.[0].replace(/[^>]/g, '').length ?? 0

/** The column `text` ends at, counting tabs to the next stop of `tab`. */
export function columnOf(text: string, tab = 4, start = 0): number {
    let col = start
    for (const ch of text) col += ch === '\t' ? tab - (col % tab) : 1
    return col
}

// A `Text` is immutable, so one scan per document serves every caller. Callers only read the result.
const scanned = new WeakMap<Text, ListItem[]>()

/** Every list item of the document, in order. Text in code, math, properties and side by side
 *  columns holds none. */
export function listItems(doc: Text): ListItem[] {
    const cached = scanned.get(doc)
    if (cached) return cached
    const out: ListItem[] = []
    const lines = [...doc.iterLines()]
    const skip = notLists(doc, lines)
    // The open items, outermost first, and for each of them (and the document) the list that the next
    // item directly inside it would join.
    let open: ListItem[] = []
    let joins = new Map<ListItem | null, List>()
    let quote = 0
    let blank = false
    let from = 0
    lines.forEach((text, i) => {
        const lineFrom = from
        from += text.length + 1
        const prefix = QUOTE.exec(text)?.[0] ?? ''
        const depth = quoteDepth(prefix)
        if (depth !== quote && !skip.has(i)) {
            open = []
            joins = new Map()
            quote = depth
        }
        const rest = text.slice(prefix.length)
        if (!skip.has(i) && !rest.trim()) {
            blank = true
            return
        }
        const m = skip.has(i) || RULE.test(rest) ? null : ITEM.exec(rest)
        if (!m) {
            // Text right under an item continues it. Anything else closes what it stands left of, and
            // the list it stands beside.
            if (blank || skip.has(i) || INTERRUPTS.test(rest) || RULE.test(rest)) {
                const column = columnOf(/^[ \t]*/.exec(rest)![0])
                while (open.length && column < open[open.length - 1]!.contentColumn) open.pop()
                joins.delete(open[open.length - 1] ?? null)
            }
            blank = false
            return
        }
        const [, indent, bullet, digits, delim, gap, first] = m
        const marker = bullet ?? digits! + delim!
        const column = columnOf(indent!)
        const spaces = columnOf(gap!, 4, column + marker.length) - column - marker.length
        // Two columns in is nested, also under a marker wider than that: a child keeps its parent when
        // the number above it grows from 9 to 10.
        while (open.length) {
            const last = open[open.length - 1]!
            if (column >= Math.min(last.contentColumn, last.column + 2)) break
            open.pop()
        }
        const parent = open[open.length - 1] ?? null
        const kind = bullet ?? delim!
        let list = joins.get(parent)
        if (list?.kind !== kind) joins.set(parent, (list = { kind, items: [] }))
        const markerFrom = lineFrom + prefix.length + indent!.length
        const item: ListItem = {
            line: i + 1,
            indentFrom: lineFrom + prefix.length,
            markerFrom,
            delimAt: markerFrom + marker.length - 1,
            column,
            contentColumn: column + marker.length + (first && spaces <= 4 ? spaces : 1),
            number: digits === undefined ? null : Number(digits),
            parent,
            list,
            index: list.items.length,
            afterBlank: blank,
        }
        list.items.push(item)
        out.push(item)
        open.push(item)
        blank = false
    })
    scanned.set(doc, out)
    return out
}

/** The 0-based lines that hold no list whatever they look like. */
function notLists(doc: Text, lines: string[]): Set<number> {
    const skip = new Set<number>()
    const add = (first: number, last: number) => {
        for (let n = first; n <= last; n++) skip.add(n)
    }
    const lineAt = (pos: number) => doc.lineAt(pos).number - 1
    for (const s of columnsIn(doc)) add(lineAt(s.from), lineAt(s.to))
    const properties = lines[0] === '---' ? extractFrontmatterBoundary(doc.toString()) : null
    if (properties) add(0, lineAt(properties.to) + 1)
    // Code and math in a quote or an item are read without the marks before them.
    let fence = fenceReader()
    let code = false
    let quote = 0
    const inQuote = (text: string) =>
        quote ? text.replace(new RegExp(`^(?: {0,3}>[ \\t]?){${quote}}`), '') : text
    lines.forEach((text, i) => {
        if (skip.has(i)) return
        const depth = quoteDepth(text)
        if (code ? depth < quote : depth !== quote) {
            fence = fenceReader()
            code = false
            quote = depth
        }
        const rest = inQuote(text)
        const body = code ? rest : rest.replace(MARKERS, '')
        // The line of a marker is still an item.
        const own = body === rest ? i : i + 1
        const line = fence(body)
        if (line) {
            code = line !== 'close'
            add(own, i)
        } else if (MATH_FENCE.test(body)) {
            // Only a closed pair is a block (mathBlock.ts).
            let end = i + 1
            while (end < lines.length && quoteDepth(lines[end]!) >= quote) {
                const below = inQuote(lines[end]!)
                if (MATH_FENCE.test(below)) return add(own, end)
                if (opensFence(below)) return
                end++
            }
        }
    })
    return skip
}
