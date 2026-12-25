import { resolveProperty } from '../../../core/src/bases/query'
import { isLink } from '../../../core/src/bases/values'
import { linkLabel } from './kanbanMeta'
import type { Row } from '../../../core/src/bases/types'

/** One property of a row as a run of plain text: a link reads as its name, a list as its items. */
export function rowText(id: string, row: Row): string {
    const one = (v: unknown): string => {
        if (v === null || v === undefined) return ''
        if (isLink(v)) return linkLabel(v)
        if (typeof v === 'object') return ''
        return linkText(String(v))
    }
    const v = resolveProperty(id, row)
    return Array.isArray(v) ? v.map(one).filter(Boolean).join(', ') : one(v)
}

/** A value with each link in it as the link's name, and anything else as it is. */
export const plainValue = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(plainValue) : isLink(v) ? linkLabel(v) : typeof v === 'string' && LINK.test(v) ? linkText(v) : v

const LINK = /^\s*!?\[\[([^\]]*)\]\]\s*$/

function linkText(s: string): string {
    const m = LINK.exec(s)
    if (!m) return s.trim()
    const [target, alias] = m[1]!.split('|')
    return (alias ?? target!.split('/').pop()!).trim()
}

/** The note a row is, or undefined for a row stored in a base file, which has none to open. */
export const rowNote = (row: Row): string | undefined =>
    Number.isInteger(row.index) ? undefined : row.file.path

/** A row's name in a column, or its note's when that is empty. */
export const rowName = (id: string, row: Row): string =>
    rowText(id, row) || (rowNote(row) ? row.file.basename : '—')
