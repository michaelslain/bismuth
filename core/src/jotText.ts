// core/src/jotText.ts
// What a jot looks like once it is written: a bullet in the jot note, or a note of its own. Pure, so
// the app's stories write the same text the server does.
import { todayISO } from './dates'

/** Local date and time to the minute: `2026-12-26 18:12`. */
export function jotStamp(at: Date): string {
    const two = (n: number) => String(n).padStart(2, '0')
    return `${todayISO(at)} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** The name of the note or folder a saved jot went to, as the panel says it: `filed in Inbox`. */
export function jotPlace(path: string, separateNotes: boolean): string {
    const parts = path.replace(/\.md$/i, '').split('/')
    return (separateNotes ? parts.at(-2) : parts.at(-1)) ?? 'your vault'
}

const CHECKBOX = /^\[[^\]]\](?=\s|$)/
// Markdown that only works at the start of a line: a fence, a heading, a quote, a table, a list, math.
const BLOCK_START = /^(?:`{3}|~{3}|#{1,6}\s|>|\||[-*+]\s|\d+[.)]\s|\$\$)/

/**
 * The bullet for `text`: later lines are indented under it, so a thought stays one list item. With
 * `at` the bullet opens with the date and time. A checkbox keeps its place after the dash, so it is
 * still a task, and its date goes on the line below, out of the task's own words. A flashcard keeps
 * its question and answer the same way.
 */
export function jotBullet(text: string, at?: Date): string {
    const lines = text.trim().split(/\r?\n/)
    if (at) {
        const stamp = jotStamp(at)
        // Blank lines on both sides keep the date out of a card whose answer is on lines of its own,
        // and out of the card jotted next.
        if (lines.some(l => /^\s*\?\??\s*$/.test(l))) lines.push('', stamp, '')
        else if (CHECKBOX.test(lines[0])) lines.splice(1, 0, stamp)
        else if (BLOCK_START.test(lines[0])) lines.unshift(stamp)
        else if (lines[0].includes('::')) lines.splice(1, 0, stamp)
        else lines[0] = `${stamp} ${lines[0]}`
    }
    return `- ${lines.map((l, i) => (i === 0 || l.trim() === '' ? l.trimEnd() : `  ${l}`)).join('\n')}\n`
}

/** The whole of a jot's own note: the text, under a `created` property with `at`. A checkbox gets the
 *  dash that makes it a task. */
export function jotNoteText(text: string, at?: Date): string {
    const words = text.trim().replace(/\r\n/g, '\n')
    const body = `${CHECKBOX.test(words) ? '- ' : ''}${words}\n`
    if (at) return `---\ncreated: ${jotStamp(at).replace(' ', 'T')}\n---\n\n${body}`
    // A thought that opens with `---` is not the note's properties.
    return body.startsWith('---') ? `\n${body}` : body
}

/** The words a jot's own note is named after: its first line, without list or checkbox marks. */
export function jotTitle(text: string): string {
    return text
        .trim()
        .split(/\r?\n/)[0]
        .replace(/^(?:[-*+>]\s+)*(?:\[[^\]]\]\s+)?/, '')
}
