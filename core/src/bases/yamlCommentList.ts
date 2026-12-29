// The comments of a YAML text, wherever they stand, from the parser's own tokens.
import { Parser } from 'yaml'
import { isRecord } from '../isRecord'

export type Comment = { offset: number; source: string }

/** Every comment under a source token of the parser. */
export function commentsOf(token: unknown, out: Comment[] = []): Comment[] {
    if (Array.isArray(token)) for (const t of token) commentsOf(t, out)
    else if (isRecord(token)) {
        if (token.type === 'comment') out.push(token as Comment)
        for (const part of ['start', 'props', 'key', 'sep', 'value', 'items', 'end']) commentsOf(token[part], out)
    }
    return out
}

/** The comments of `yaml`, in order, with the line each is on. `firstLine` is the number of its first line. */
export function yamlComments(yaml: string, firstLine = 1): { line: number; text: string }[] {
    return commentsOf([...new Parser().parse(yaml)])
        .sort((a, b) => a.offset - b.offset)
        .map(c => ({ line: firstLine + yaml.slice(0, c.offset).split('\n').length - 1, text: c.source.trimEnd() }))
}
