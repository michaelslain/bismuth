// bench/dogfood/ledger.ts — the list of UX problems the dogfood runs found.
//
// One markdown file, one line per problem:
//   - [ ] 2026-12-19 annoying // kanban base: card rename does nothing // <actual> (expected: <expected>) // steps: <steps> // shot: <path>
// An open line (`- [ ]`) is one nobody has judged yet. The Roadmap's daily review turns open lines
// into Roadmap items and ticks them, so each is judged once. PURE: text in, text out.

import type { Finding } from './errands'

const oneLine = (s: string): string =>
    s.replace(/\s+/g, ' ').replace(/ \/\/ /g, ' / ').trim()

const key = (where: string, title: string): string =>
    `${oneLine(where)}: ${oneLine(title)}`.toLowerCase()

export const LEDGER_HEADER = `# Dogfood finds

UX problems the daily dogfood run hit in Bismuth. An open line is not on the Roadmap yet.

`

/** The `where: title` of every line, open or ticked, as written. */
export function knownProblems(ledger: string, openOnly = false): string[] {
    const out: string[] = []
    for (const line of ledger.split('\n')) {
        const m = line.match(/^- \[( |x)\] \S+ \S+ \/\/ (.+?) \/\/ /)
        if (m && (!openOnly || m[1] === ' ')) out.push(m[2])
    }
    return out
}

export function formatFinding(day: string, f: Finding): string {
    const parts = [
        `${oneLine(f.where)}: ${oneLine(f.title)}`,
        `${oneLine(f.actual)} (expected: ${oneLine(f.expected)})`,
        `steps: ${oneLine(f.steps)}`,
    ]
    if (f.screenshot) parts.push(`shot: ${oneLine(f.screenshot)}`)
    return `- [ ] ${day} ${f.severity} // ${parts.join(' // ')}`
}

/** The ledger with `findings` appended, skipping any already listed (same place and title). */
export function appendFindings(
    ledger: string,
    day: string,
    findings: Finding[],
): { text: string; added: number } {
    const seen = new Set(knownProblems(ledger).map(k => k.toLowerCase()))
    let text = ledger || LEDGER_HEADER
    if (!text.endsWith('\n')) text += '\n'
    let added = 0
    for (const f of findings) {
        const k = key(f.where, f.title)
        if (seen.has(k)) continue
        seen.add(k)
        text += formatFinding(day, f) + '\n'
        added++
    }
    return { text, added }
}
