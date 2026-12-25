// `bismuth plot check` — draw each ```vega-lite fence of a note the way the app does, off screen, and
// say which ones cannot be drawn and why, in the words the note itself would show. A plot drawn from
// a base reads that base's rows here, as `bismuth base rows` does, and an agent never gets a row or
// a name it may not see.
import { readFileSync } from 'node:fs'
import { isBasePath, isBaseText } from '../../../core/src/bases/baseFile'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { resolveBaseRows, resolveRefPath } from '../../../core/src/bases/source'
import { todayISO } from '../../../core/src/dates'
import { readNote } from '../../../core/src/files'
import { aiDenyEntries } from '../../../core/src/linkFix/rows'
import { fileBasename } from '../../../core/src/pathUtils'
import { agentDenyEntries, filterByPath } from '../../../core/src/visibilityFilter'
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, fail, optionalVault, out, positionals } from '../args'
import { readsDeniedBase } from '../baseValidate'
import { plotFences } from '../plotFences'

export type PlotProblem = { line: number; error: string }

/** The rows a base yields to a plot, or why there are none to draw. */
export type BaseReader = (
    ref: string,
) => Promise<{ rows: Record<string, unknown>[] } | { error: string }>

/** Reads bases from `vault`, or says that there is none to read them from. */
export function baseReader(vault: string | undefined): BaseReader {
    return async ref => {
        const { noBase, plotRows } = await import('../../../app/src/editor/plotData')
        if (!vault) return { error: `not in a vault, so the base for ${ref} cannot be read` }
        // Throws when visibility cannot be determined: fail closed, never caught.
        const entries = await agentDenyEntries(vault)
        // A hidden base answers exactly like a missing one, or its name would be confirmed.
        const missing = { error: noBase(ref) }
        if (await readsDeniedBase(vault, { kind: 'base', ref }, entries)) return missing
        const path = await resolveRefPath(vault, ref)
        let text: string
        try {
            text = await readNote(vault, path)
        } catch {
            return missing
        }
        if (!(isBasePath(path) || isBaseText(text))) return missing
        const { config } = parseBaseFile(text, { name: fileBasename(path), path })
        const read = await resolveBaseRows(path, {
            root: vault,
            today: todayISO(),
            aiDeny: () => aiDenyEntries(vault),
        })
        // Filtered before the view runs, so no formula or limit sees a hidden note.
        return { rows: plotRows(config, filterByPath(read, entries, r => r.file.path)) }
    }
}

/** The fences of `text` that cannot be drawn; with `spec`, the whole text is one spec. */
export async function plotProblems(
    text: string,
    spec = false,
    readBase: BaseReader = baseReader(undefined),
): Promise<{ plots: number; problems: PlotProblem[] }> {
    // Loaded here, so vega costs nothing to every other command.
    const { drawPlot } = await import('../../../app/src/editor/vegaDraw')
    const { plotErrorLine, readPlotSpec } = await import('../../../app/src/editor/vegaSpec')
    const { plotBases } = await import('../../../app/src/editor/plotData')
    const { DEFAULT_INKS } = await import('../../../app/src/editor/diagramInks')
    const fences = spec ? [{ line: 1, source: text }] : plotFences(text)
    const problems: PlotProblem[] = []
    for (const fence of fences) {
        try {
            const rows: Record<string, Record<string, unknown>[]> = {}
            let unread: string | undefined
            for (const ref of plotBases(readPlotSpec(fence.source))) {
                const read = await readBase(ref)
                if ('rows' in read) rows[ref] = read.rows
                else unread ??= read.error
            }
            if (unread) problems.push({ line: fence.line, error: unread })
            else await drawPlot(fence.source, DEFAULT_INKS, rows)
        } catch (err) {
            problems.push({ line: fence.line, error: plotErrorLine(err) })
        }
    }
    return { plots: fences.length, problems }
}

export const commands: CommandMap = {
    'plot check': {
        summary:
            'Draw every ```vega-lite block in a note (or the one spec in any other file, or on stdin with -) as the app would, and report the ones that fail, with their line; exits 1 on any',
        usage: '<note.md | spec.json | ->',
        args: { positionals: ['path'], flags: { pretty: 'bool' } },
        run: async args => {
            const [file] = positionals(args, BOOLEAN_FLAGS)
            if (!file) fail(`usage: plot check ${commands['plot check'].usage}`)
            let text: string
            try {
                text = file === '-' ? await Bun.stdin.text() : readFileSync(file, 'utf8')
            } catch {
                return fail(`plot check: cannot read ${file}`)
            }
            // A note's plots are its fences; any other file, or stdin, is one spec.
            const { plots, problems } = await plotProblems(
                text,
                file === '-' || !/\.(md|markdown)$/i.test(file),
                baseReader(optionalVault(args)),
            )
            out({ ok: problems.length === 0, path: file, plots, problems }, args)
            if (problems.length > 0) process.exitCode = 1
        },
    },
}
