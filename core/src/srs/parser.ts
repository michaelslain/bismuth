import type { ParsedCard, SchedulingInfo } from './types'
import { parseScheduling, SR_COMMENT_RE, stripScheduling } from './scheduler'
import { readFences, type Fences } from '../codeFences'
import { stripCommentsByLine } from '../noteComments'

const BASE_TAG = 'flashcards'
export const CLOZE_RE = /==[^=]+==|\{\{[^}]+\}\}|\*\*[^*]+\*\*/g

/** Given a note's tag strings (without leading '#'), return deck paths for the flashcard tag.
 *  "flashcards" -> "", "flashcards/a/b" -> "a/b". Non-flashcard tags are dropped. */
export function deckPathsFromTags(tags: string[]): string[] {
    return tags
        .filter(t => t === BASE_TAG || t.startsWith(BASE_TAG + '/'))
        .map(t => (t === BASE_TAG ? '' : t.slice(BASE_TAG.length + 1)))
}

const isSeparator = (line: string) => line.trim() === '?' || line.trim() === '??'

/** Split a note body into blocks of consecutive non-blank lines, tracking the start line index. A
 *  blank line inside the code fence of a multi-line card's answer does not end the card: a fence that
 *  opens after the card's `?` line and closes stays whole. Cards written directly below such a fence
 *  stay cards of their own; below a fence with no blank line, only when nothing but one-line cards
 *  follows (`onlyCards`), so an answer that goes on keeps all of its lines and its schedule. */
function splitBlocks(allLines: string[], { code, closer }: Fences): { lines: string[]; start: number }[] {
    const blocks: { lines: string[]; start: number }[] = []
    let cur: string[] = []
    let start = 0
    let answering = false
    const end = () => {
        if (cur.length) blocks.push({ lines: cur, start })
        cur = []
        answering = false
    }

    for (let i = 0; i < allLines.length; i++) {
        const line = allLines[i]
        if (line.trim() === '') {
            end()
            continue
        }
        if (cur.length === 0) start = i
        const close = closer.get(i) ?? -1
        const fence = answering && close > i ? allLines.slice(i, close + 1) : []
        if (fence.some(l => l.trim() === '') && !opensAgain(fence)) {
            cur.push(...fence)
            i = close
            const blank = allLines.findIndex((l, j) => j > close && l.trim() === '')
            const below = allLines.slice(close + 1, blank < 0 ? undefined : blank)
            if (below.length && isScheduleLine(below[0])) {
                // the card's own schedule is its last line
                cur.push(below[0])
                i++
                end()
            } else if (holdsCards(below, strandedSchedule(cur, start, code) >= 0)) end()
            continue
        }
        if (fence.length && !opensAgain(fence)) {
            // the card's own schedule may sit between the fence and the cards
            const own = isScheduleLine(allLines[close + 1] ?? '') ? 1 : 0
            if (onlyCards(allLines, close + 1 + own, own > 0, closer)) {
                cur.push(...fence, ...allLines.slice(close + 1, close + 1 + own))
                i = close + own
                end()
                continue
            }
        }
        // a `?` with nothing above it has no front to answer
        if (!code[i] && isSeparator(line) && cur.length) answering = true
        cur.push(line)
    }

    end()
    return blocks
}

/** Whether a fence holds another opening like its own below a later `?` line: its closer was left out, and
 *  it runs on into the fence of a later card. */
function opensAgain(fence: string[]): boolean {
    const mark = fence[0].match(/`{3,}|~{3,}/)?.[0]
    if (!mark) return false
    const blank = fence.findIndex(l => l.trim() === '')
    const next = fence.findIndex((l, i) => i > blank && isSeparator(l))
    return (
        next >= 0 &&
        fence.slice(next).some(l => l.trim().startsWith(mark) && l.trim().replaceAll(mark[0], '').trim() !== '')
    )
}

/** Whether the lines directly below an answer's fence are cards rather than more of the answer. A line
 *  that a review gave a schedule is one. Without a schedule, `std::vector`, `::` in inline code and marked
 *  words are answer text, and a schedule on the last line belongs to the card above unless that card has
 *  its own (`scheduled`). */
function holdsCards(lines: string[], scheduled: boolean): boolean {
    const last = lines.at(-1)
    const claimed = !scheduled && last !== undefined && isScheduleLine(last)
    return parseText(lines.join('\n')).some(c => {
        if (c.type === 'multi-basic' || c.type === 'multi-reversed') return true
        if (c.scheduling.length > 0) return c.inlineSchedule || scheduled
        if (c.type === 'cloze' || claimed) return false
        return hasSpacedMark(lines[c.startLine])
    })
}

/** Whether a line has a `::` with a space beside it, outside inline code. */
const hasSpacedMark = (line: string) => /\s::|::\s/.test(line.replace(/`[^`]*`/g, ''))

/** Whether the lines from `from` to the next blank line are one-line cards, one at least. A tight
 *  `a::b` reads as code (`std::vector`), so it counts only once a review gave it a schedule. Once a
 *  review has parted the cards, by a schedule on the first line or the answer's own above it (`own`),
 *  they stay parted when other text is added below; a `?` line or a schedule line still joins them. */
function onlyCards(lines: string[], from: number, own: boolean, closer: Fences['closer']): boolean {
    let reviewed = own
    let i = from
    for (; i < lines.length && lines[i].trim() !== ''; i++) {
        const close = closer.get(i) ?? -1
        if (close > i) {
            // Code added below reviewed cards. Text after code that holds a blank line would be a block of
            // its own, whose schedule reads the same as the answer's: such a block stays the answer's.
            const fence = lines.slice(i, close + 1)
            if (i === from || !reviewed || fence.some(isScheduleLine) || opensAgain(fence)) return false
            if (fence.some(l => l.trim() === '') && (lines[close + 1] ?? '').trim() !== '') return false
            i = close
            continue
        }
        if (isSeparator(lines[i]) || isScheduleLine(lines[i])) return false
        const card = parseBlock([lines[i]], i, -1, i, [])
        const scheduled = card !== null && card.scheduling.length > 0
        if (card && card.type !== 'cloze' && (scheduled || hasSpacedMark(lines[i]))) {
            if (i === from) reviewed ||= scheduled
        } else if (i === from || !reviewed) return false
    }
    return i > from
}

const isScheduleLine = (line: string) => line.trim().startsWith('<!--SR:') && SR_COMMENT_RE.test(line)

/** The line of a schedule that sits inside a fence, right before the first blank line of the card, or
 *  -1: where a review that took the blank line for the card's end wrote it. */
function strandedSchedule(lines: string[], start: number, code: boolean[]): number {
    const i = lines.findIndex(l => l.trim() === '') - 1
    return i >= 0 && code[start + i] && isScheduleLine(lines[i]) ? i : -1
}

/** Pull the SR comment (and the FSRS one beside it) off a single line. Returns the cleaned line
 *  + the line itself as the text the schedule is read from (or null with no SR comment). */
function splitInlineSr(line: string): { clean: string; sr: string | null } {
    if (!SR_COMMENT_RE.test(line)) return { clean: line, sr: null }
    return { clean: stripScheduling(line), sr: line }
}

/** The line that parts a multi-line card's front from its back: a `??` line, else a `?` line, or -1. A
 *  separator inside code is code. One in a fence that does not close in the block counts only when the
 *  block has no other, so a card whose fence was left open keeps its answer. */
function separatorAt(lines: string[], fenced: Fenced[], from: number): number {
    const find = (mark: string, where: Fenced) =>
        lines.findIndex((l, i) => i >= from && fenced[i] === where && l.trim() === mark)
    for (const where of ['no', 'open'] as const)
        for (const mark of ['??', '?']) {
            const at = find(mark, where)
            if (at >= 0) return at
        }
    return -1
}

/** Where a line of a block sits: outside code, in a fence that closes in the block, or in one that does
 *  not. A fence whose closer was left out and that runs on into the next one (`opensAgain`) is open. */
type Fenced = 'no' | 'closed' | 'open'

function fencedLines(lines: string[], start: number, { code, closer }: Fences): Fenced[] {
    const out = lines.map((_, i): Fenced => (code[start + i] ? 'open' : 'no'))
    for (let i = 0; i < lines.length; i++) {
        const close = (closer.get(start + i) ?? -1) - start
        if (close > i && close < lines.length && !opensAgain(lines.slice(i, close + 1)))
            out.fill('closed', i, close + 1)
    }
    return out
}

function countCloze(text: string): number {
    const m = text.match(CLOZE_RE)
    return m ? m.length : 0
}

/** Parse all flashcards out of a note body, in document order. Comments are no part of a card; the line
 *  numbers of a card are the body's own. */
export function parseCards(body: string): ParsedCard[] {
    if (!body.includes('%%')) return parseText(body)
    const { text, lines } = stripCommentsByLine(body)
    return parseText(text).map(card => ({
        ...card,
        startLine: lines[card.startLine].first,
        endLine: lines[card.endLine].last,
        scheduleLine: lines[card.scheduleLine]?.first ?? -1,
    }))
}

function parseText(body: string): ParsedCard[] {
    const cards: ParsedCard[] = []
    const allLines = body.split('\n')
    const fences = readFences(allLines.map(l => l.replace(/\r$/, '')))
    const { code, closer } = fences
    for (const block of splitBlocks(allLines, fences)) {
        const { lines, start } = block

        // A multi-line block may end with a standalone SR comment line.
        let scheduleLine = -1
        let contentLines = lines
        let fenced = fencedLines(lines, start, fences)
        let multiSchedule: SchedulingInfo[] = []
        const lastIdx = lines.length - 1
        const stranded = strandedSchedule(lines, start, code)
        let endLine = start + lastIdx
        if (lines.length > 1 && isScheduleLine(lines[lastIdx])) {
            scheduleLine = start + lastIdx
            multiSchedule = parseScheduling(lines[lastIdx])
            contentLines = lines.slice(0, lastIdx)
            endLine--
        } else if (stranded >= 0) {
            scheduleLine = start + stranded
            multiSchedule = parseScheduling(lines[stranded])
            // code that shares the line stays part of the answer
            const rest = stripScheduling(lines[stranded]).replace(/^ /, '')
            const kept = rest.trim() ? [rest] : []
            contentLines = lines.toSpliced(stranded, 1, ...kept)
            fenced = fenced.toSpliced(stranded, 1, ...kept.map(() => fenced[stranded]))
        }

        // A blank line inside a fence splits it across blocks. The leading lines of a block that
        // sit in a fence opened above hold code, never a marker.
        let carried = 0
        while (
            carried < contentLines.length &&
            code[start + carried] &&
            !closer.has(start + carried)
        )
            carried++
        if (carried === contentLines.length) continue
        const separator = separatorAt(contentLines, fenced, carried)
        // A schedule below a `Q :: A` line whose code holds a `?` was written for a card that took that
        // `?` as its separator, so it does not make the block a multi-line card.
        const codeMark = separator < 0 && contentLines.some((l, i) => i >= carried && isSeparator(l))

        // A block that opens on a `Q :: A` line and holds no `?`/`??` line and no standalone
        // schedule is not a multi-line card, so each `::` line in it is a card of its
        // own: `Q :: A` followed straight by `- a bullet` (a jot, a note under it) stays a card, and
        // the lines beside it are prose. A block opening on anything else (a code fence, prose, a
        // multi-line cloze) keeps its multi-line reading. Only notes tagged `flashcards` are read,
        // so `word:: value` lines there are cards, as a single one always was.
        if (
            contentLines.length > 1 &&
            (scheduleLine === -1 || codeMark) &&
            !code[start + carried] &&
            contentLines[carried].includes('::') &&
            separator < 0
        ) {
            const inline = contentLines.flatMap((line, i) =>
                !code[start + i] && line.includes('::') ? [{ line, at: start + i }] : [],
            )
            if (inline.length > 0) {
                for (const { line, at } of inline) {
                    const card = parseBlock([line], at, -1, at, [])
                    if (card) cards.push(card)
                }
                continue
            }
        }

        const card = parseBlock(
            contentLines,
            start,
            scheduleLine,
            endLine,
            multiSchedule,
            carried,
            separator,
        )
        if (card) cards.push(card)
    }
    return cards
}

function parseBlock(
    lines: string[],
    startLine: number,
    scheduleLine: number,
    endLine: number,
    multiSchedule: SchedulingInfo[],
    carried = 0,
    separator = -1,
): ParsedCard | null {
    const base = { startLine, endLine, scheduleLine }

    // Single-line card: schedule (if any) is inline on the same line. Under a carried fence, a
    // standalone schedule keeps the block in the multi-line reading below, which reads it.
    if (lines.length - carried === 1 && (carried === 0 || scheduleLine === -1)) {
        base.startLine += carried
        const { clean, sr } = splitInlineSr(lines[carried])
        const scheduling = sr ? parseScheduling(sr) : []
        if (clean.includes(':::')) {
            const [front, back] = splitOnce(clean, ':::')
            if (!front || !back) return null
            return {
                type: 'single-reversed',
                front,
                back,
                subCount: 2,
                scheduling,
                inlineSchedule: true,
                ...base,
            }
        }
        if (clean.includes('::')) {
            const [front, back] = splitOnce(clean, '::')
            if (!front || !back) return null
            return {
                type: 'single-basic',
                front,
                back,
                subCount: 1,
                scheduling,
                inlineSchedule: true,
                ...base,
            }
        }
        const clozeCount = countCloze(clean)
        if (clozeCount > 0) {
            return {
                type: 'cloze',
                front: '',
                back: '',
                clozeText: clean,
                subCount: clozeCount,
                scheduling,
                inlineSchedule: true,
                ...base,
            }
        }
        return null
    }

    // Multi-line card: any schedule was already split off as a standalone line (multiSchedule).
    if (separator >= 0) {
        const front = lines.slice(0, separator).join('\n').trim()
        const back = lines
            .slice(separator + 1)
            .join('\n')
            .trim()
        if (!front || !back) return null
        const reversed = lines[separator].trim() === '??'
        return {
            type: reversed ? 'multi-reversed' : 'multi-basic',
            front,
            back,
            subCount: reversed ? 2 : 1,
            scheduling: multiSchedule,
            inlineSchedule: false,
            ...base,
        }
    }
    const whole = lines.slice(carried).join('\n')
    const clozeCount = countCloze(whole)
    if (clozeCount > 0) {
        return {
            type: 'cloze',
            front: '',
            back: '',
            clozeText: whole,
            subCount: clozeCount,
            scheduling: multiSchedule,
            inlineSchedule: false,
            ...base,
        }
    }
    return null
}

function splitOnce(s: string, sep: string): [string, string] {
    const i = s.indexOf(sep)
    return [s.slice(0, i).trim(), s.slice(i + sep.length).trim()]
}
