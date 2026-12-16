// `bismuth plot check` — draw each ```vega-lite fence of a note the way the app does, off screen, and
// say which ones cannot be drawn and why, in the words the note itself would show.
import { readFileSync } from 'node:fs'
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, fail, out, positionals } from '../args'
import { plotFences } from '../plotFences'

export type PlotProblem = { line: number; error: string }

/** The fences of `text` that cannot be drawn; with `spec`, the whole text is one spec. */
export async function plotProblems(
    text: string,
    spec = false,
): Promise<{ plots: number; problems: PlotProblem[] }> {
    // Loaded here, so vega costs nothing to every other command.
    const { drawPlot } = await import('../../../app/src/editor/vegaDraw')
    const { plotErrorLine } = await import('../../../app/src/editor/vegaSpec')
    const { DEFAULT_INKS } = await import('../../../app/src/editor/diagramInks')
    const fences = spec ? [{ line: 1, source: text }] : plotFences(text)
    const problems: PlotProblem[] = []
    for (const fence of fences) {
        try {
            await drawPlot(fence.source, DEFAULT_INKS)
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
            const { plots, problems } = await plotProblems(text, file === '-' || !/\.(md|markdown)$/i.test(file))
            out({ ok: problems.length === 0, path: file, plots, problems }, args)
            if (problems.length > 0) process.exitCode = 1
        },
    },
}
