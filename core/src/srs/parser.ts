import type { ParsedCard, SchedulingInfo } from './types'
import { parseScheduling, SR_COMMENT_RE, stripScheduling } from './scheduler'
import { readFences, type Fences } from '../codeFences'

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
 *  stay cards of their own. */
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
    return parseCards(lines.join('\n')).some(c => {
        if (c.type === 'multi-basic' || c.type === 'multi-reversed') return true
        if (c.scheduling.length > 0) return c.inlineSchedule || scheduled
        if (c.type === 'cloze' || claimed) return false
        return /\s::|::\s/.test(lines[c.startLine].replace(/`[^`]*`/g, ''))
    })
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

function hasMultiSeparator(lines: string[]): boolean {
    return lines.some(isSeparator)
}

function countCloze(text: string): number {
    const m = text.match(CLOZE_RE)
    return m ? m.length : 0
}

/** Parse all flashcards out of a note body, in document order. */
export function parseCards(body: string): ParsedCard[] {
    const cards: ParsedCard[] = []
    const allLines = body.split('\n')
    const fences = readFences(allLines.map(l => l.replace(/\r$/, '')))
    const { code, closer } = fences
    for (const block of splitBlocks(allLines, fences)) {
        const { lines, start } = block

        // A multi-line block may end with a standalone SR comment line.
        let scheduleLine = -1
        let contentLines = lines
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
            contentLines = lines.toSpliced(stranded, 1, ...(rest.trim() ? [rest] : []))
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

        // A block that opens on a `Q :: A` line and holds no `?`/`??` line and no standalone
        // schedule is not a multi-line card, so each `::` line in it is a card of its
        // own: `Q :: A` followed straight by `- a bullet` (a jot, a note under it) stays a card, and
        // the lines beside it are prose. A block opening on anything else (a code fence, prose, a
        // multi-line cloze) keeps its multi-line reading. Only notes tagged `flashcards` are read,
        // so `word:: value` lines there are cards, as a single one always was.
        if (
            contentLines.length > 1 &&
            scheduleLine === -1 &&
            !code[start + carried] &&
            contentLines[carried].includes('::') &&
            !hasMultiSeparator(contentLines.slice(carried))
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
    const sepRev = lines.findIndex((l, i) => i >= carried && l.trim() === '??')
    if (sepRev >= 0) {
        const front = lines.slice(0, sepRev).join('\n').trim()
        const back = lines
            .slice(sepRev + 1)
            .join('\n')
            .trim()
        if (!front || !back) return null
        return {
            type: 'multi-reversed',
            front,
            back,
            subCount: 2,
            scheduling: multiSchedule,
            inlineSchedule: false,
            ...base,
        }
    }
    const sepBasic = lines.findIndex((l, i) => i >= carried && l.trim() === '?')
    if (sepBasic >= 0) {
        const front = lines.slice(0, sepBasic).join('\n').trim()
        const back = lines
            .slice(sepBasic + 1)
            .join('\n')
            .trim()
        if (!front || !back) return null
        return {
            type: 'multi-basic',
            front,
            back,
            subCount: 1,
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
