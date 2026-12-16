// The ```vega-lite fences in a note, with the line each one's spec starts on, for `bismuth plot check`.
// Pure. A fence opens with three or more backticks or tildes and the info string `vega-lite`, and
// closes with a run of the same character at least as long, as in the editor; one left open runs
// to the end of the note.

export type PlotFence = { line: number; source: string }

export function plotFences(text: string): PlotFence[] {
    const lines = text.split(/\r?\n/)
    const fences: PlotFence[] = []
    let open: { mark: string; line: number; body: string[] } | null = null
    let other: string | null = null
    lines.forEach((line, n) => {
        if (open) {
            if (new RegExp(`^ {0,3}${open.mark[0]}{${open.mark.length},}\\s*$`).test(line)) {
                fences.push({ line: open.line, source: open.body.join('\n') })
                open = null
            } else open.body.push(line)
            return
        }
        if (other) {
            if (new RegExp(`^ {0,3}${other[0]}{${other.length},}\\s*$`).test(line)) other = null
            return
        }
        const m = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(line)
        if (!m) return
        if (m[2]!.toLowerCase() === 'vega-lite') open = { mark: m[1]!, line: n + 2, body: [] }
        else other = m[1]!
    })
    // TypeScript narrows `open` to null here, not seeing the forEach callback assign it.
    const left = open as { line: number; body: string[] } | null
    if (left) fences.push({ line: left.line, source: left.body.join('\n') })
    return fences
}
