// The lines of the error log that name or quote a hidden note. The log is open to the shell of a vault that hides nothing,
// so they are kept in a file of their own beside it, which is not (visibility.ts). Whoever reads the log reads both.
import { readFileSync } from 'node:fs'
import { hiddenErrorsPath } from './places'
import { appErrorsPath, moveErrorLines, type AppErrorEntry } from '../appErrors'
import { textsHoldingHidden } from '../hiddenInTexts'
import type { HiddenSet } from '../hiddenInChats'
import { realOr } from '../visibility'

type Line = { line: string; entry: AppErrorEntry }

/** The lines of `file` that are of the vault, or of none that is named: those may quote a note of any. */
function linesOf(file: string, vault: string): Line[] {
    let text: string
    try {
        text = readFileSync(file, 'utf8')
    } catch {
        return []
    }
    return text.split('\n').flatMap(line => {
        try {
            const entry = JSON.parse(line) as AppErrorEntry
            return typeof entry?.message === 'string' && typeof entry.ts === 'string' && (!entry.vault || realOr(entry.vault) === realOr(vault)) ? [{ line, entry }] : []
        } catch {
            return []
        }
    })
}

function holding(set: HiddenSet, lines: Line[]): Set<string> {
    const held = textsHoldingHidden(set, lines.map(({ entry }, i) => ({ id: String(i), text: [entry.message, entry.stack, entry.where, entry.source].filter(Boolean).join('\n') })))
    return new Set(lines.filter((_, i) => held.has(String(i))).map(l => l.line))
}

/** Move each line of the vault to the file it belongs in. With `keepsAll` none that is closed is opened again: the text of a
 *  note that is gone is not there to tell its lines by. */
export function closeErrors(vault: string, set: HiddenSet, keepsAll = false): void {
    const open = linesOf(appErrorsPath(), vault)
    const shut = linesOf(hiddenErrorsPath(), vault)
    if (open.length + shut.length === 0) return
    const held = holding(set, [...open, ...shut])
    moveErrorLines(appErrorsPath(), hiddenErrorsPath(), new Set(open.map(l => l.line).filter(l => held.has(l))))
    if (!keepsAll) moveErrorLines(hiddenErrorsPath(), appErrorsPath(), new Set(shut.filter(l => l.entry.vault && !held.has(l.line)).map(l => l.line)))
}

/** The lines that name or quote what is in `set`. */
export function errorsOf(vault: string, set: HiddenSet): AppErrorEntry[] {
    const lines = [...linesOf(appErrorsPath(), vault), ...linesOf(hiddenErrorsPath(), vault)]
    const held = holding(set, lines)
    return lines.filter(l => held.has(l.line)).map(l => l.entry)
}

/** Delete those lines. Resolves to how many went. */
export function dropErrors(vault: string, set: HiddenSet): number {
    const all = [appErrorsPath(), hiddenErrorsPath()].map(file => [file, linesOf(file, vault)] as const)
    const held = holding(set, all.flatMap(([, lines]) => lines))
    for (const [file] of all) moveErrorLines(file, null, held)
    return held.size
}
