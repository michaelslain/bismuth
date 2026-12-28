// `bismuth plot check` — draw each ```vega-lite fence of a note the way the app does, off screen, and
// say which ones cannot be drawn and why, in the words the note itself would show. A plot drawn from
// a base reads that base's rows here, as `bismuth base rows` does, and an agent never gets a row or
// a name it may not see.
import { readPlainSync } from '../../../memory/src'
import { readFileSync } from 'node:fs'
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, fail, optionalVault, out, positionals } from '../args'
import { stdinText } from '../stdin'
import { readBaseRef } from '../baseRef'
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
        const base = await readBaseRef(vault, ref)
        return base ? { rows: plotRows(base.config, await base.rows()) } : { error: noBase(ref) }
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
                // a shell's own `<(…)`, or its input, is a pipe that something writes to
                text = file === '-' ? await stdinText() : /^\/(dev\/(fd\/|stdin$)|proc\/self\/fd\/)/.test(file) ? readFileSync(file, 'utf8') : readPlainSync(file)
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
