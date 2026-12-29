// app/src/editor/listItems.ts
//
// The lists of a markdown document, read line by line. The syntax tree is not used: it leaves out a
// numbered list indented under a wider parent marker, and it can lag behind a long document. Pure:
// no view, DOM or Solid imports.
import type { Text } from '@codemirror/state'
import { columnsIn } from './columnsDoc'
import { extractFrontmatterBoundary } from './frontmatterUtils'
import { columnOf, fenceReader, opensFence } from './fences'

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
// A number with nothing after it can be an empty item (`countsAsItem`). A bare bullet is not one: it can
// underline a heading.
const ITEM = /^([ \t]*)(?:([-+*])(?=[ \t])|(\d{1,9})([.)])(?=[ \t]|$))([ \t]*)(\S?)/
const MARKERS = /^(?:[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+)+/
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const MATH_FENCE = /^\s*\$\$\s*$/
/** Lines that end a paragraph above them without a blank line between: they never continue an item. */
const INTERRUPTS = /^[ \t]*(?:#{1,6}(?:[ \t]|$)|<[a-z!/])/i

/** The `>` marks a line starts with, and the space after them. */
export const quoteMarks = (text: string): string => QUOTE.exec(text)?.[0] ?? ''

export const quoteDepth = (text: string) => quoteMarks(text).replace(/[^>]/g, '').length

/** The first `depth` `>` marks a line starts with. */
const marksTo = (text: string, depth: number): string =>
    depth ? (new RegExp(`^(?: {0,3}>[ \\t]?){${depth}}`).exec(text)?.[0] ?? '') : ''

/** The column the text or mark after the first `depth` `>` marks of a line starts at. */
const columnAfter = (text: string, depth: number): number =>
    columnOf(/^[ \t]*/.exec(text.slice(marksTo(text, depth).length))![0])

/** Whether a line right under an item's text goes on with it, wherever it stands. */
export const continuesText = (rest: string): boolean =>
    !/^[ \t]*>/.test(rest) && !ITEM.test(rest) && !RULE.test(rest) && !INTERRUPTS.test(rest) && !MATH_FENCE.test(rest) && !opensFence(rest)

// A `Text` is immutable, so one scan per document serves every caller. Callers only read the result.
const scanned = new WeakMap<Text, Scan>()

type Scan = {
    items: ListItem[]
    /** The 1-based lines that are only a number and read as the end of a sentence. */
    sentenceEnds: Set<number>
}

/** Every list item of the document, in order. Text in code, math, properties and side by side
 *  columns holds none. A line that is only a number, `2.`, is an item where it counts on in a list:
 *  anywhere else it is a sentence's last word, or a number still being typed. `bare` says so for the
 *  lines it knows, by where the delimiter is. With a space after it, `2. `, it always is one. */
export const listItems = (doc: Text, bare?: (delimAt: number) => boolean | undefined): ListItem[] =>
    scan(doc, bare).items

/** Whether line `n` (1-based) is only a number and the end of a sentence: one that is no item, or one
 *  with a space after it, `1999. `, right under text and counting on from nothing. */
export const endsSentence = (doc: Text, n: number): boolean => scan(doc).sentenceEnds.has(n)

function scan(doc: Text, bare?: (delimAt: number) => boolean | undefined): Scan {
    const cached = bare ? undefined : scanned.get(doc)
    if (cached) return cached
    const out: ListItem[] = []
    const sentenceEnds = new Set<number>()
    const lines = [...doc.iterLines()]
    const { skip, fenced, depths } = notLists(doc, lines)
    // The open items, outermost first, and for each of them (and the document) the list that the next
    // item directly inside it would join.
    let open: ListItem[] = []
    let joins = new Map<ListItem | null, List>()
    let quote = 0
    // What a quote inside an item left open: the lists around it go on after it.
    const around: { quote: number; column: number; open: ListItem[]; joins: Map<ListItem | null, List> }[] = []
    let blank = false
    // Whether the line above is text left of the item it would continue: a sentence, not a list.
    let paragraph = false
    // The line above, when it is text: the item it opens, or 'text' under one or outside a list.
    let above: ListItem | 'text' | null = null
    let from = 0
    lines.forEach((text, i) => {
        const lineFrom = from
        from += text.length + 1
        // In code a `>` past the quote the code is in is the code's own.
        const depth = skip.has(i) ? (depths.get(i) ?? 0) : quoteDepth(text)
        const prefix = skip.has(i) ? marksTo(text, depth) : quoteMarks(text)
        if (depth !== quote || around.length) {
            for (let up = around.at(-1); up; up = around.at(-1)) {
                if (depth > up.quote && columnAfter(text, up.quote) >= up.column) break
                ;({ quote, open, joins } = around.pop()!)
                above = null
            }
            if (depth !== quote) {
                const column = depth > quote ? columnAfter(text, quote) : 0
                const holder = depth > quote ? open.findLastIndex(it => column >= it.contentColumn) : -1
                if (holder >= 0) {
                    open.length = holder + 1
                    // It parts the lists above and below it in that item.
                    joins.delete(open[holder]!)
                    around.push({ quote, column: open[holder]!.contentColumn, open, joins })
                }
                open = []
                joins = new Map()
                quote = depth
                above = null
            }
        }
        const rest = text.slice(prefix.length)
        if (!rest.trim()) {
            // An empty line of code in an item is that item's.
            if (!skip.has(i)) blank = true
            paragraph = false
            above = null
            return
        }
        /** Whether a line that is only a number stands in a list's count, above or below it. */
        const countsAsItem = (digits: string, delim: string, indent: string): boolean => {
            const known = bare?.(lineFrom + text.length - 1)
            if (known !== undefined) return known
            return !paragraph && countsOn(digits, delim, indent)
        }
        const countsOn = (digits: string, delim: string, indent: string): boolean => {
            const column = columnOf(indent)
            const holder = open.findLast(it => column >= Math.min(it.contentColumn, it.column + 2))
            const list = joins.get(holder ?? null)
            const last = list?.kind === delim ? list.items[list.items.length - 1] : undefined
            if (last?.number === Number(digits) - 1 && !sentenceEnds.has(last.line)) return true
            for (let n = i + 1; n < lines.length; n++) {
                const below = lines[n]!
                const line = below.slice(marksTo(below, quote).length)
                if (!line.trim()) continue
                const at = columnOf(/^[ \t]*/.exec(line)![0])
                if (quoteDepth(below) < quote || at < column) return false
                if (at > column) continue
                const next = ITEM.exec(line)
                // Two numbers alone do not vouch for each other: `1998.`, `1999.`.
                return next?.[4] === delim && !!next[6] && Number(next[3]) === Number(digits) + 1
            }
            return false
        }
        const read = skip.has(i) || RULE.test(rest) ? null : ITEM.exec(rest)
        /** Whether a number alone with a space after it, `1999. `, goes on with the text above it. */
        const goesOn = (digits: string, delim: string, indent: string): boolean => {
            if (Number(digits) === 1 || !above) return false
            if (above !== 'text' && columnOf(indent) < above.contentColumn) return false
            return !countsOn(digits, delim, indent)
        }
        const alone = read?.[3] && !read[6] ? read : null
        const args = alone && ([alone[3]!, alone[4]!, alone[1]!] as const)
        const ends = !!args && (alone[5] ? goesOn(...args) : !countsAsItem(...args))
        if (ends) sentenceEnds.add(i + 1)
        const m = ends && !alone![5] ? null : read
        if (!m) {
            above = !skip.has(i) && (ends || continuesText(rest)) ? 'text' : null
            const inside = open[open.length - 1]
            paragraph =
                !skip.has(i) && !INTERRUPTS.test(rest) && !RULE.test(rest) &&
                !(inside && columnOf(/^[ \t]*/.exec(rest)![0]) >= inside.contentColumn)
            // Text right under an item continues it, and under its code it does not. Anything else
            // closes what it stands left of, and the list it stands beside.
            if (blank || skip.has(i) || fenced.has(i - 1) || INTERRUPTS.test(rest) || RULE.test(rest)) {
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
        paragraph = false
        above = ends ? 'text' : item
    })
    const result = { items: out, sentenceEnds }
    if (!bare) scanned.set(doc, result)
    return result
}

/** The 0-based lines that hold no list whatever they look like, those of them that are fenced code, and
 *  how many `>` marks the code or math on a line stands behind. */
function notLists(doc: Text, lines: string[]): { skip: Set<number>; fenced: Set<number>; depths: Map<number, number> } {
    const skip = new Set<number>()
    const fenced = new Set<number>()
    const depths = new Map<number, number>()
    let quote = 0
    const add = (first: number, last: number) => {
        for (let n = first; n <= last; n++) {
            skip.add(n)
            depths.set(n, quote)
        }
    }
    const lineAt = (pos: number) => doc.lineAt(pos).number - 1
    for (const s of columnsIn(doc)) add(lineAt(s.from), lineAt(s.to))
    const properties = lines[0] === '---' ? extractFrontmatterBoundary(doc.toString()) : null
    if (properties) add(0, lineAt(properties.to) + 1)
    // Code and math in a quote or an item are read without the marks before them.
    let fence = fenceReader()
    let code = false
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
        const line = fence(rest)
        const body = line === 'body' || line === 'close' ? rest : rest.replace(MARKERS, '')
        // The line of a marker is still an item.
        const own = body === rest ? i : i + 1
        if (!line) code = false
        if (line) {
            code = line !== 'close'
            add(own, i)
            fenced.add(i)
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
    return { skip, fenced, depths }
}
