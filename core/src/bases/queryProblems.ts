// What a ```query block says that drawing leaves out without a word: a key nothing reads, a value no
// one can make sense of, a filter that fails to parse. `bismuth note check` prints these. Pure: what
// needs the vault (does the base exist, does a row have that property) is checked by the caller.
import { parseDocument } from 'yaml'
import { todayISO } from '../dates'
import { parseBase } from './parse'
import { lex } from './lexer'
import { unreadExpr } from './parser'
import { PART_KEYS } from './partOptions'
import { flatEntries, parseQueryBlock, splitCommas, unreadFlatKeys } from './queryBlock'
import { looksLikeTaskDsl, translateTaskDsl } from './taskDsl'
import { SLICE_LOOKS, VIEW_TYPES } from './types'

/** `line` is 0-based within the block's body. */
export type QueryProblem = { line: number; message: string }

/** Keys only a flat block reads. */
const FLAT_ONLY = ['of', 'tasks', 'as', 'from', 'where', 'group', 'days', 'only', 'look']
const FLAT_KEYS = [...FLAT_ONLY, 'view', 'sort', 'limit', ...Object.keys(PART_KEYS)]

/** Whether a block is a whole base config, not a flat spec. */
export const isConfigBlock = (body: string): boolean =>
    /^(views|filters|formulas|properties|schema|source)\s*:/m.test(body)

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!

/** Whether `expr` holds one `=` outside a string or a regex. No token is made of it, so a blank in its
 *  place reads the same; inside a literal it does not. */
function hasLoneEquals(expr: string): boolean {
    const tokens = (text: string) => JSON.stringify(lex(text))
    const all = tokens(expr)
    return [...expr.matchAll(/(?<![=!<>])=(?![=>])/g)].some(
        ({ index }) => tokens(`${expr.slice(0, index)} ${expr.slice(index + 1)}`) === all,
    )
}

/** Why a filter expression does not do what it says, or undefined. */
function filterProblem(expr: string): string | undefined {
    try {
        if (hasLoneEquals(expr)) return `"=" compares nothing, write ==`
        const rest = unreadExpr(expr)
        if (!rest) return undefined
        const word = /^(and|or)\b/i.exec(rest)?.[1]
        if (word)
            return `"${word}" ends the filter and what follows is dropped, write ${word.toLowerCase() === 'and' ? '&&' : '||'}`
        if (/^\s*not\s/i.test(expr)) return `"not" is not read in a filter, write !`
        return `"${rest}" is dropped: the filter ends before it`
    } catch (e) {
        return `"${expr}" cannot be read: ${errorText(e)}`
    }
}

/** Every expression of a filter tree. What is no filter is `base validate`'s to name. */
const filterTexts = (node: unknown): string[] =>
    typeof node === 'string'
        ? [node]
        : node && typeof node === 'object'
          ? Object.values(node).flatMap(list => (Array.isArray(list) ? list.flatMap(filterTexts) : []))
          : []

function taskFilterProblem(text: string): string | undefined {
    if (!looksLikeTaskDsl(text)) return filterProblem(text)
    const unknown = translateTaskDsl(text, todayISO()).unrecognized
    return unknown?.length ? `these filters are not understood and match everything: ${unknown.join(', ')}` : undefined
}

/** The problems of a flat block. */
export function flatQueryProblems(body: string): QueryProblem[] {
    const problems: QueryProblem[] = []
    const entries = flatEntries(body)
    // Of a key written twice the last counts.
    const at = new Map(entries.flatMap(e => (e.key ? [[e.key, e] as const] : [])))
    const value = (key: string) => at.get(key)?.value ?? ''
    const say = (key: string, message: string) =>
        problems.push({ line: at.get(key)?.line ?? 0, message: `${key}: ${message}` })

    for (const e of entries)
        if (!e.key) problems.push({ line: e.line, message: `"${e.value}" is not a key and a value, so it is skipped` })
    for (const key of at.keys())
        if (!FLAT_KEYS.includes(key))
            say(key, value('of') ? 'is not read in a block, set it in the base' : 'is not read in a block')

    const block = parseQueryBlock(body)
    if (!value('of') && !at.has('tasks'))
        problems.push({ line: 0, message: 'has no of: or tasks:, so it draws no rows' })
    if (value('of') && at.has('tasks')) say('tasks', 'is not read beside of:')
    if (at.has('from') && (value('of') || !at.has('tasks'))) say('from', 'is read only with tasks:')

    const layout = at.has('view') ? 'view' : 'as'
    if (value(layout) && !block.layoutGiven)
        say(layout, `${value(layout)} is not a layout, use one of: ${VIEW_TYPES.join(', ')}`)
    if (value('limit') && !(Number(value('limit')) > 0)) say('limit', `${value('limit')} is not a number above 0`)
    if (value('sort') && splitCommas(value('sort')).length !== (block.sort?.length ?? 0))
        say('sort', `${value('sort')} cannot be read, write: property desc, "name with spaces"`)
    for (const key of unreadFlatKeys(body))
        say(key, `${value(key)} is not ${PART_KEYS[key as keyof typeof PART_KEYS]}`)

    if (value('days') && !block.days) say('days', `${value('days')} is not a whole number from 1 to 31`)
    if (value('look') && !SLICE_LOOKS.some(l => l === value('look').toLowerCase()))
        say('look', `${value('look')} is not one of: ${SLICE_LOOKS.join(', ')}`)
    if (!value('days')) for (const key of ['only', 'look']) if (at.has(key)) say(key, 'is read only with days:')

    const where = value('where') && filterProblem(value('where'))
    if (where) say('where', where)
    const tasks = !value('of') && value('tasks') && taskFilterProblem(value('tasks'))
    if (tasks) say('tasks', tasks)
    return problems.sort((a, b) => a.line - b.line)
}

/** The problems of a block that is a whole base config, beyond those any base can have. */
export function configQueryProblems(body: string): QueryProblem[] {
    const doc = parseDocument(body, { logLevel: 'error' })
    const bad = doc.errors[0]
    const unread = (line: number, why: string): QueryProblem[] => [
        { line, message: `is not valid yaml, so nothing in it is read: ${why.replace(/ at line .*$/, '')}` },
    ]
    if (bad) return unread((bad.linePos?.[0].line ?? 1) - 1, errorText(bad))
    let raw: Record<string, unknown> | null
    try {
        raw = doc.toJS()
    } catch (e) {
        // An alias with no anchor, such as the text `**Books**` without quotes.
        return unread(0, errorText(e))
    }
    const lines = body.split('\n')
    const problems: QueryProblem[] = []
    const source = raw?.source
    // Beside a `source:` of one line these two narrow its rows. A base's own rows are never narrowed so,
    // and a filter written after the source's own `where` wins over the key.
    const narrows = typeof source === 'string' && !/^\s*base\b/i.test(source)
    const read = !narrows ? [] : /\swhere\s/i.test(source) ? ['from'] : ['from', 'where']
    for (const key of FLAT_ONLY.filter(k => !read.includes(k))) {
        const line = keyLine(lines, key)
        if (line >= 0) problems.push({ line, message: `${key}: is not read in a block that holds a whole base` })
    }
    const config = parseBase(body)
    if (source !== undefined && !config.source)
        problems.push({
            line: Math.max(keyLine(lines, 'source'), 0),
            message: 'source: is not one of: notes, files, tasks, links, base, so every note is a row',
        })

    // What cannot be read at all is `base validate`'s to say; this is what is dropped without a word.
    const dropped = (key: string, expr: string, problem: string | undefined) => {
        if (!problem || problem.includes('cannot be read')) return
        const own = lines.findIndex(l => l.includes(expr))
        problems.push({ line: own >= 0 ? own : Math.max(keyLine(lines, key), 0), message: `${key}: ${problem}` })
    }
    const spec = config.source
    if (spec && spec.kind !== 'base' && spec.where)
        dropped('source', spec.where, spec.kind === 'tasks' ? taskFilterProblem(spec.where) : filterProblem(spec.where))
    for (const expr of filterTexts(config.filters)) dropped('filters', expr, filterProblem(expr))
    return problems.sort((a, b) => a.line - b.line)
}

/** The 0-based line a top-level key is written on, or -1. */
export const keyLine = (lines: string[], key: string): number =>
    lines.findIndex(l => l.startsWith(key) && /^\s*:/.test(l.slice(key.length)))
