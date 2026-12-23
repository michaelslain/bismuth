// app/src/editor/queryBuilderEdit.ts
// Pure, DOM-free editing helpers for the no-code query builder's CodeMirror side: turning a
// generated block body into fence text, and rewriting an EXISTING ```query fence's body in
// place. No Solid, no DOM — unit-tested directly like blockLocate.ts / slashMenu.ts.
import type { EditorState, TransactionSpec } from '@codemirror/state'
import { queryRanges } from './queryRanges'

/** Wrap a generated block body in ```query fences, ready to insert into a document. */
export function queryFenceText(body: string): string {
    return '```query\n' + body + '\n```'
}

/** A transaction that replaces block `blockIndex`'s BODY (the text between its ```query fence
 *  lines) with `body`, or `null` if that index no longer names a fence — e.g. the document
 *  changed (another edit, a save/reload) between when the index was captured and when the
 *  caller is ready to apply it. Refusing to act beats guessing a neighbour, same rule as
 *  blockLocate.ts's locateBlockIndex. */
export function replaceQueryBody(
    state: EditorState,
    blockIndex: number,
    body: string,
): TransactionSpec | null {
    const ranges = queryRanges(state)
    const range = ranges[blockIndex]
    if (!range) return null
    return {
        changes: {
            from: range.bodyFrom,
            to: range.bodyFrom + range.body.length,
            insert: body,
        },
    }
}

/** `body` with the flat key `key` set to `value`, or removed when `value` is undefined. Every
 *  other line stays as it is. Of a key written twice the last counts, as in `parseQueryBlock`. */
export function setQueryKey(body: string, key: string, value: string | undefined): string {
    const lines = body.split('\n')
    const at = keyLines(lines, key)
    const line = `${key}: ${value}`
    if (value === undefined) return lines.filter((_, i) => !at.includes(i)).join('\n')
    if (at.length) lines[at[at.length - 1]] = line
    else {
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
        lines.push(line)
    }
    return lines.join('\n')
}

/** The lines that set `key`. A line inside a block scalar (`tasks: |-`) is that value's text. */
function keyLines(lines: string[], key: string): number[] {
    const found: number[] = []
    let scalar = -1
    lines.forEach((l, i) => {
        if (!l.trim()) return
        const indent = l.length - l.trimStart().length
        if (scalar >= 0 && indent > scalar) return
        const m = /^\s*([^:]+?)\s*:\s*(.*?)\s*$/.exec(l)
        scalar = m && /^[|>][+-]?$/.test(m[2]) ? indent : -1
        if (m?.[1] === key) found.push(i)
    })
    return found
}
