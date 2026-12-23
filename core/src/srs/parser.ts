import type { ParsedCard, SchedulingInfo } from './types'
import { parseScheduling, SR_COMMENT_RE, stripScheduling } from './scheduler'
import { readFences } from '../codeFences'

const BASE_TAG = 'flashcards'
export const CLOZE_RE = /==[^=]+==|\{\{[^}]+\}\}|\*\*[^*]+\*\*/g

/** Given a note's tag strings (without leading '#'), return deck paths for the flashcard tag.
 *  "flashcards" -> "", "flashcards/a/b" -> "a/b". Non-flashcard tags are dropped. */
export function deckPathsFromTags(tags: string[]): string[] {
    return tags
        .filter(t => t === BASE_TAG || t.startsWith(BASE_TAG + '/'))
        .map(t => (t === BASE_TAG ? '' : t.slice(BASE_TAG.length + 1)))
}

/** Split a note body into blocks of consecutive non-blank lines, tracking the start line index. */
function splitBlocks(body: string): { lines: string[]; start: number }[] {
    const allLines = body.split('\n')
    const blocks: { lines: string[]; start: number }[] = []
    let cur: string[] = []
    let start = 0

    for (let i = 0; i < allLines.length; i++) {
        const line = allLines[i]
        if (line.trim() === '') {
            if (cur.length) {
                blocks.push({ lines: cur, start })
                cur = []
            }
        } else {
            if (cur.length === 0) start = i
            cur.push(line)
        }
    }

    if (cur.length) blocks.push({ lines: cur, start })
    return blocks
}

/** Pull the SR comment (and the FSRS one beside it) off a single line. Returns the cleaned line
 *  + the line itself as the text the schedule is read from (or null with no SR comment). */
function splitInlineSr(line: string): { clean: string; sr: string | null } {
    if (!SR_COMMENT_RE.test(line)) return { clean: line, sr: null }
    return { clean: stripScheduling(line), sr: line }
}

function hasMultiSeparator(lines: string[]): boolean {
    return lines.some(l => l.trim() === '?' || l.trim() === '??')
}

function countCloze(text: string): number {
    const m = text.match(CLOZE_RE)
    return m ? m.length : 0
}

/** Parse all flashcards out of a note body, in document order. */
export function parseCards(body: string): ParsedCard[] {
    const cards: ParsedCard[] = []
    const { code, closer } = readFences(body.split('\n').map(l => l.replace(/\r$/, '')))
    for (const block of splitBlocks(body)) {
        const { lines, start } = block

        // A multi-line block may end with a standalone SR comment line.
        let scheduleLine = -1
        let contentLines = lines
        let multiSchedule: SchedulingInfo[] = []
        const lastIdx = lines.length - 1
        if (
            lines.length > 1 &&
            lines[lastIdx].trim().startsWith('<!--SR:') &&
            SR_COMMENT_RE.test(lines[lastIdx])
        ) {
            scheduleLine = start + lastIdx
            multiSchedule = parseScheduling(lines[lastIdx])
            contentLines = lines.slice(0, lastIdx)
        }
        const endLine = start + contentLines.length - 1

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
