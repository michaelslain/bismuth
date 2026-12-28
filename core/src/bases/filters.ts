import type { EvalContext, FilterNode } from './types'
import { parseExpr } from './parser'
import type { Expr } from './ast'
import { evaluate } from './evaluate'
import { truthy } from './values'
import { createError } from '../error'

const parseCache = new Map<string, Expr>()

const JOINS = ['and', 'or', 'not'] as const

/** What a part of a filter is when it is neither an expression nor a list of them, in words. */
export const notAFilter = (node: unknown): string =>
    `${JSON.stringify(node)} is not a filter: write an expression, or \`and\`, \`or\` or \`not\` over a list of them`

/** Why a filter cannot be run, naming the part at fault: `and: "a == 1"` where a list belongs. Null
 *  when it can be run. An expression that does not parse is no such fault: it matches no row. */
export function filterProblem(node: unknown, at = 'filters'): string | null {
    if (!node || typeof node === 'string') return null
    if (typeof node !== 'object') return `${at}: ${notAFilter(node)}`
    const join = JOINS.find(k => k in node)
    if (!join) return null
    const list = (node as Record<string, unknown>)[join]
    if (!Array.isArray(list)) return `${at}: ${notAFilter(node)}`
    for (const [i, part] of list.entries()) {
        const problem = filterProblem(part, `${at}.${join}[${i}]`)
        if (problem) return problem
    }
    return null
}

/** Whether a row passes. Throws EINVAL, in words, on a filter that `filterProblem` faults. */
export function passesFilter(
    node: FilterNode | undefined,
    ctx: EvalContext,
): boolean {
    if (!node) return true

    if (typeof node === 'string') {
        try {
            let expr = parseCache.get(node)
            if (!expr) {
                expr = parseExpr(node)
                parseCache.set(node, expr)
            }
            return truthy(evaluate(expr, ctx))
        } catch {
            return false
        }
    }

    if (typeof node !== 'object') throw createError('EINVAL', filterProblem(node)!)
    const join = JOINS.find(k => k in node)
    if (join && !Array.isArray((node as Record<string, unknown>)[join])) throw createError('EINVAL', filterProblem(node)!)
    if ('and' in node) return node.and.every(n => passesFilter(n, ctx))
    if ('or' in node) return node.or.some(n => passesFilter(n, ctx))
    if ('not' in node) return node.not.every(n => !passesFilter(n, ctx))
    return true
}

export function combineFilters(
    a: FilterNode | undefined,
    b: FilterNode | undefined,
): FilterNode | undefined {
    if (a === undefined) return b
    if (b === undefined) return a
    return { and: [a, b] }
}
