// The parts of a wikilink's inner text (`[[target#anchor|alias]]`, between the brackets). Every
// parser that reads a link's target or alias goes through here, so they agree on one rule set.
// Pure: no I/O, no framework imports.

/** Split `target#anchor|alias` into its trimmed parts. A pipe written `\|` separates like `|`
 *  (inside a markdown table a bare pipe would end the cell, so Obsidian writes `[[Note\|Alias]]`
 *  there), and its backslash belongs to neither side. `#` splits on its first occurrence. `anchor` is the text
 *  after the `#` (a heading, or `^id` for a block); absent parts are undefined. */
export function splitWikilinkInner(inner: string): {
    target: string
    anchor?: string
    alias?: string
} {
    const pipe = inner.indexOf('|')
    let left = pipe === -1 ? inner : inner.slice(0, pipe)
    if (pipe !== -1 && left.endsWith('\\')) left = left.slice(0, -1)
    const alias = pipe === -1 ? undefined : inner.slice(pipe + 1).trim()
    const hash = left.indexOf('#')
    const anchor = hash === -1 ? undefined : left.slice(hash + 1).trim()
    const target = (hash === -1 ? left : left.slice(0, hash)).trim()
    return {
        target,
        ...(anchor ? { anchor } : {}),
        ...(alias ? { alias } : {}),
    }
}

/** Where a link's target text ends inside its inner text, where the left part (target and heading)
 *  ends, and where its alias bar is (-1 when none). A bar written `\|` belongs to neither side. */
export function innerParts(inner: string): { targetEnd: number; leftEnd: number; pipe: number } {
    const pipe = inner.indexOf('|')
    let leftEnd = pipe === -1 ? inner.length : pipe
    if (pipe !== -1 && inner[pipe - 1] === '\\') leftEnd--
    const hash = inner.slice(0, leftEnd).indexOf('#')
    return { targetEnd: hash === -1 ? leftEnd : hash, leftEnd, pipe }
}
