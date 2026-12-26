import { resolveProperty } from '../../../core/src/bases/query'
import { linkTargetOf } from '../../../core/src/bases/fileLinks'
import { isLink, truthy } from '../../../core/src/bases/values'
import { noteId } from '../../../core/src/pathUtils'
import type { Row, ViewConfig } from '../../../core/src/bases/types'
import { rowName, rowNote, rowText } from './rowText'

export type TreeRow = {
    id: string
    label: string
    depth: number
    /** The last child of its parent. */
    last: boolean
    /** The other columns, in one run. */
    meta: string
    /** The `dot:` property holds. True when the view names none. */
    on: boolean
    row: Row
}

const bare = (id: string) => id.replace(/^note\./, '')

/** Rows in tree order, each under the row its `parent:` property names: by that row's label, or by
 *  its note. A row whose parent is not among the rows, and every row of a loop's first member,
 *  sits at the top level, so each row is drawn exactly once. */
export function treeRows(rows: Row[], view: ViewConfig, columns: string[]): TreeRow[] {
    const parentKey = view.parent ?? 'parent'
    const hidden = new Set([parentKey, view.dot].filter(k => k !== undefined).map(k => bare(k!)))
    const [labelCol = 'file.name', ...rest] = columns.filter(c => !hidden.has(bare(c)))
    const labels = rows.map(r => rowName(labelCol, r))

    const byName = new Map<string, number>()
    const byPath = new Map<string, number>()
    const remember = (map: Map<string, number>, name: string, i: number) => {
        const key = name.toLowerCase()
        if (key && !map.has(key)) map.set(key, i)
    }
    labels.forEach((label, i) => remember(byName, label, i))
    rows.forEach((r, i) => {
        // A row stored in a base file has the base's own path, which names no single row.
        if (Number.isInteger(r.index)) return
        remember(byPath, noteId(r.file.path), i)
        remember(byName, r.file.basename, i)
    })

    const parentOf = rows.map((r, i) => {
        const raw = resolveProperty(parentKey, r)
        const v = Array.isArray(raw) ? raw[0] : raw
        const target = linkTargetOf(v)
        const text = rowText(parentKey, r)
        const linked = isLink(v) || (typeof v === 'string' && v.trim().startsWith('[['))
        // A link names a note by its path first, as it does anywhere; plain text is a label first.
        const tries: [Map<string, number>, string][] = linked
            ? [[byPath, target], [byName, target], ...(target.includes('/') ? [] : [[byName, text] as [Map<string, number>, string]])]
            : [[byName, text], [byPath, target], [byName, target]]
        for (const [map, name] of tries) {
            const at = map.get(name.toLowerCase())
            if (name && at !== undefined && at !== i) return at
        }
        // A path that names no note here still names a stored row by its last part. A note of that
        // name in another folder is another note.
        const at = byName.get((target.split('/').pop() ?? '').toLowerCase())
        return at !== undefined && at !== i && !rowNote(rows[at]!) ? at : -1
    })
    // Cut each loop at the first of its rows, which then stands at the top.
    const state = new Uint8Array(rows.length)
    for (let start = 0; start < rows.length; start++) {
        const path: number[] = []
        let at = start
        while (at >= 0 && state[at] === 0) {
            state[at] = 1
            path.push(at)
            at = parentOf[at]!
        }
        if (at >= 0 && state[at] === 1) parentOf[Math.min(...path.slice(path.indexOf(at)))] = -1
        for (const i of path) state[i] = 2
    }

    const children = new Map<number, number[]>()
    parentOf.forEach((p, i) => children.set(p, [...(children.get(p) ?? []), i]))
    const out: TreeRow[] = []
    const stack = (children.get(-1) ?? []).map((i, n, all) => ({ i, depth: 0, last: n === all.length - 1 })).reverse()
    while (stack.length) {
        const { i, depth, last } = stack.pop()!
        const row = rows[i]!
        out.push({
            id: String(i),
            label: labels[i]!,
            depth,
            last,
            meta: rest.map(c => rowText(c, row)).filter(Boolean).join('  '),
            on: view.dot === undefined || truthy(resolveProperty(view.dot, row)),
            row,
        })
        const kids = children.get(i) ?? []
        for (let n = kids.length - 1; n >= 0; n--)
            stack.push({ i: kids[n]!, depth: depth + 1, last: n === kids.length - 1 })
    }
    return out
}

/** Text mermaid would read as syntax or markup, as its own character codes. */
const quoted = (s: string) => s.replace(/[^\p{L}\p{N} .,:;/()+\-—_%]/gu, c => `#${c.codePointAt(0)};`)

/** The tree as a mermaid flowchart, a row's box under the id `n<row id>`. A row whose dot is off has
 *  a dashed box, and a box whose row is a note has the class `linked`. */
export function treeDiagram(rows: TreeRow[]): string {
    const lines = ['flowchart TD']
    const above: string[] = []
    for (const r of rows) {
        const id = `n${r.id}`
        lines.push(`${id}["${quoted(r.label)}${r.meta ? `<br/>${quoted(r.meta)}` : ''}"]${r.on ? '' : ':::off'}`)
        if (r.depth > 0) lines.push(`${above[r.depth - 1]} --> ${id}`)
        above[r.depth] = id
    }
    lines.push('classDef off stroke-dasharray: 4 3')
    const linked = rows.filter(r => rowNote(r.row)).map(r => `n${r.id}`)
    if (linked.length) lines.push(`class ${linked.join(',')} linked`)
    return lines.join('\n')
}
