import { isScalar, parse, stringify, parseDocument, visit, type Document, type Node } from 'yaml'
import { AppError } from './error'
import { digitsOf, keepTagged, readYamlDigits, writeSourceDigits, YAML_DIGITS, YAML_WRITTEN } from './bases/exactNumbers'

export interface Frontmatter {
    data: Record<string, unknown>
    body: string
}

/** Regex to match YAML frontmatter block at start of markdown (handles \r\n too). */
export const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

/**
 * Parse a frontmatter YAML block (the text between the fences) without ever warning: a collection
 * key such as `{{date}}` is legal YAML that the yaml package otherwise reports on every parse.
 * An empty block is `{}`; a parse error or a document that is not a map (scalar, list) is `null`,
 * so a caller that must fail closed can tell it from "no keys".
 */
export function parseFrontmatterData(yaml: string): Record<string, unknown> | null {
    try {
        const v = parse(yaml, { logLevel: 'error' }) as unknown
        if (v === null || v === undefined) return {}
        if (typeof v !== 'object' || Array.isArray(v)) return null
        return readYamlDigits(v as Record<string, unknown>, yaml)
    } catch {
        return null
    }
}

/**
 * Split a note into its frontmatter keys and body. Frontmatter that is malformed, or a list or
 * scalar rather than a map, reads as `{}`: every caller looks up properties, so a non-map block
 * behaves exactly like one with no keys.
 */
export function parseFrontmatter(md: string): Frontmatter {
    const m = md.match(FRONTMATTER_REGEX)
    if (!m) return { data: {}, body: md }
    // Real vaults contain notes with malformed YAML — tolerate it rather than crash.
    return { data: parseFrontmatterData(m[1] ?? '') ?? {}, body: md.slice(m[0].length) }
}

function frontmatterError(reason: string, line: number): AppError {
    // `line` counts inside the block; the note has the opening `---` above it.
    return new AppError(
        'PARSE_ERROR',
        `the frontmatter has an error on line ${line + 1} (${reason}), so the note was left unchanged; fix it first`,
    )
}

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split('\n').length

/** The line of the first `*name` that points at no anchor, which parses but cannot be read. */
function brokenAliasLine(doc: Document, fmText: string): number {
    let offset = 0
    visit(doc, {
        Alias: (_, alias) => {
            if (alias.resolve(doc)) return undefined
            offset = alias.range?.[0] ?? 0
            return visit.BREAK
        },
    })
    return lineAt(fmText, offset)
}

/** The block as an editable document and its keys. Throws PARSE_ERROR when it does not parse or
 *  is not a map, since writing it back would lose what it holds. */
function editableFrontmatter(fmText: string) {
    const doc = parseDocument(fmText, { logLevel: 'error', customTags: [YAML_DIGITS, ...YAML_WRITTEN] })
    const error = doc.errors[0]
    if (error)
        throw frontmatterError(
            error.message.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, ''),
            error.linePos?.[0].line ?? 1,
        )
    let data: unknown
    try {
        data = doc.toJSON()
    } catch (e) {
        throw frontmatterError((e as Error).message, brokenAliasLine(doc, fmText))
    }
    if (data === null || data === undefined) {
        // `~` or `null` alone holds nothing, and a key cannot be set on it
        doc.contents = null
        return { doc, data: {} as Record<string, unknown> }
    }
    if (typeof data !== 'object' || Array.isArray(data))
        throw frontmatterError(
            'it is not a set of "key: value" properties',
            lineAt(fmText, doc.contents?.range?.[0] ?? 0),
        )
    return { doc, data: data as Record<string, unknown> }
}

/**
 * Mutate frontmatter in markdown: set a key, delete a key, or apply a mutation function.
 * Preserves YAML formatting (flow vs block arrays, key order, quoting, comments) by editing
 * via the `yaml` Document API. Preserves body verbatim. If no frontmatter exists, prepends a
 * new block. If the last key is removed, drops the whole `---` block.
 * Throws PARSE_ERROR, before `mutate` runs, on a block that does not parse or is not a map.
 */
export function mutateFrontmatter(
    md: string,
    mutate: (
        doc: any,
        data: Record<string, unknown>,
        fmText: string,
    ) => { keep: boolean; result: string },
): string {
    const m = md.match(FRONTMATTER_REGEX)
    const fmText = m?.[1] ?? ''
    const body = m ? md.slice(m[0].length) : md

    const { doc, data } = editableFrontmatter(fmText)
    const writeTagged = keepTagged(doc)
    const { keep, result } = mutate(doc, data, fmText)
    if (result) return result
    if (!keep) return body // Last key removed → body only.
    if (doc.contents === null) return md // nothing was set on an empty or missing block
    // lineWidth: 0 — never fold. The daemon's process/cron frontmatter parser is line-based, and
    // a folded `args:` continuation line read as an empty args list (2026-09-04).
    writeTagged()
    writeSourceDigits(doc)
    let out = doc.toString({ flowCollectionPadding: false, lineWidth: 0 })
    if (!out.endsWith('\n')) out += '\n'
    return `---\n${out}---\n${body}`
}

/** `node` with the comments and the anchor of `old`, the value it takes the place of. */
function withComments(node: Node, old: unknown): Node {
    if (isScalar(old)) {
        const { comment, commentBefore, spaceBefore, anchor } = old
        Object.assign(node, { comment, commentBefore, spaceBefore, anchor })
    }
    return node
}

/**
 * Set a single frontmatter key on a note, returning the rewritten markdown.
 * Preserves the original YAML formatting (flow vs block arrays, key order,
 * quoting, comments) by editing via the `yaml` Document API rather than
 * round-tripping through a plain object. Preserves the body verbatim. If the
 * note had no frontmatter, a new block is prepended ahead of the existing body.
 * Throws PARSE_ERROR on frontmatter that does not parse (see `mutateFrontmatter`).
 */
export function setFrontmatterKey(
    md: string,
    key: string,
    value: unknown,
): string {
    const m = md.match(FRONTMATTER_REGEX)
    if (!m) {
        // No existing frontmatter: synthesise a fresh block.
        return `---\n${stringify({ [key]: value }, { lineWidth: 0, customTags: [YAML_DIGITS] })}---\n${md}`
    }
    return mutateFrontmatter(md, doc => {
        // as a node: `set` with a value that is an object would drop the comment beside the old one
        doc.set(key, digitsOf(value) === undefined ? value : withComments(doc.createNode(value), doc.get(key, true)))
        return { keep: true, result: '' }
    })
}

/**
 * Remove a single frontmatter key from a note, returning the rewritten markdown.
 * Preserves the rest of the YAML (order, formatting, other keys) and the body.
 * If the key isn't present, the note is returned unchanged. If removing the key
 * empties the frontmatter, the whole `---` block is dropped (no dangling fence or
 * blank line is left behind).
 */
export function deleteFrontmatterKey(md: string, key: string): string {
    const m = md.match(FRONTMATTER_REGEX)
    if (!m) return md // no frontmatter — nothing to delete
    return mutateFrontmatter(md, (doc, data) => {
        if (!doc.has(key)) return { keep: true, result: m.input! } // unchanged
        doc.delete(key)
        delete data[key]
        const isEmpty = Object.keys(data).length === 0
        return { keep: !isEmpty, result: '' }
    })
}
