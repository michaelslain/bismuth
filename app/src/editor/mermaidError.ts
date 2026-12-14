// app/src/editor/mermaidError.ts — mermaid's errors as one short line. Pure, so it is testable
// without loading mermaid.

/** One short line saying why mermaid could not draw a source. A parse error drops mermaid's list
 *  of the grammar tokens it expected (`'AMP', 'COLON', …`), which names nothing a writer typed, and
 *  keeps the line and what it found there. */
export function errorLine(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err)
    const lines = raw
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
    if (!lines.length) return 'could not draw this diagram'
    const at = /^Parse error on line (\d+):?$/.exec(lines[0]!)
    if (at) {
        const got = /got '([^']+)'/.exec(raw)?.[1]
        if (got === 'EOF') return 'the diagram ends too early'
        return `parse error on line ${at[1]}${got ? `, unexpected ${got.toLowerCase()}` : ''}`
    }
    const unknown = /^No diagram type detected.*?text:\s*(\S+)/.exec(lines[0]!)
    if (unknown) return `unknown diagram type: ${unknown[1]}`
    return lines[0]!
}
