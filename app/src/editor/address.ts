// app/src/editor/address.ts
// Whether a word in running text is part of an address rather than prose: a path (`notes/plan.md`),
// a URL, an email, a file name, a tag, a mention (`@file`, `[[note]]`, `~memory`, `/command`). Pure.

/** A run without spaces that is an address: a mark in front, a slash or an `@` inside, or a file
 *  extension at its end (lowercase, so `end.Next` with a missing space is still two words). */
const ADDRESS = /^[@~/#]\S|[\w.-]\/[\w.-]*[./]|:\/\/|\S@\S|\w\.[a-z][a-z0-9]{1,4}$/

/** Whether position `at` of `text` is in one. */
export function inAddress(text: string, at: number): boolean {
    const link = text.lastIndexOf('[[', at)
    if (link >= 0 && !/\]\]|\n/.test(text.slice(link, at)) && /^[^\n[]*\]\]/.test(text.slice(at))) return true
    let from = at
    while (from > 0 && !/\s/.test(text[from - 1]!)) from--
    let to = at
    while (to < text.length && !/\s/.test(text[to]!)) to++
    const run = text.slice(from, to).replace(/^[([{"'“‘]+|[)\]}"'”’.,;:!?]+$/g, '')
    return ADDRESS.test(run)
}

/** Whether position `at` of `text` is on a line quoted with `>`. */
export function inQuote(text: string, at: number): boolean {
    return /^\s*>/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at + 1))
}
