// app/src/bases/queryGen.ts
//
// Pure, DOM-free codegen + parse for the no-code visual Query Builder. Given a
// `BuilderState` (the modal's reactive store) it produces the text BETWEEN the
// ```query fences (no fences), and given an existing block body it best-effort
// reverses that back into a `BuilderState` for editing.
//
// Two unrelated query formats are produced (verified against
// core/src/bases/queryBlock.ts + core/src/bases/sourceSpec.ts +
// docs/bases/query-block.md):
//
//   - Notes / files -> a FULL INLINE CONFIG: `source: notes where <Bases-expr>` (or
//               `source: files where …`, every file the sidebar lists) plus the
//               flat view keys `view`, `sort`, `groupBy`, `limit`. This is
//               the ONLY inline way to iterate notes-with-filters (a flat block
//               cannot iterate notes — only `of:`/`tasks:` produce a source).
//   - Tasks  -> a FLAT spec: `tasks: <Obsidian-Tasks DSL>` (+ optional `from:`,
//               `view:`, `group:`, `limit:`).
//   - Base   -> a FLAT spec: `of: [[Base]]` (+ optional `where:`, `view:`,
//               `group:`, `limit:`).
//
// build()/parse() are NOT required to be byte-identical (YAML key order may
// differ); the contract is that build(parse(body)) is SEMANTICALLY equivalent,
// and a non-reversible expression always survives verbatim in a raw field so no
// hand-edited query is ever dropped.
//
// Pure + DOM-free (no Solid, no api.ts) so it runs under `bun test` like
// slashMenu.ts.

import { flatPartLine, PART_KEYS, readPartOptions, unreadPartKeys, type PartOptions } from '../../../core/src/bases/partOptions'
import { parse as yamlParse, stringify as yamlStringify } from 'yaml'
import { parseExpr } from '../../../core/src/bases/parser'
import { parseQueryBlock, unreadFlatKeys } from '../../../core/src/bases/queryBlock'
import type { Expr } from '../../../core/src/bases/ast'
import type { SortSpec, ViewType } from '../../../core/src/bases/types'
import { VIEW_TYPES } from '../../../core/src/bases/types'
import { legacyView } from '../../../core/src/bases/parse'
import { VALUELESS } from './filterOps'

// ---------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------

export type BuilderSource = 'notes' | 'files' | 'tasks' | 'links' | 'base'

/** Coarse value-type of a note property, used to pick the operator set + value editor. */
export type PropType =
    'string' | 'number' | 'date' | 'boolean' | 'tag' | 'list' | 'link'

/** The operator vocabulary for a single notes filter row. `raw` escapes the visual model and
 *  emits `val` verbatim (used when round-tripping an expression the builder can't reverse). */
export type NotesOp =
    | 'equals'
    | 'not_equals'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'contains'
    | 'starts_with'
    | 'ends_with'
    | 'matches'
    | 'has_tag'
    | 'not_tag'
    | 'in_folder'
    | 'folder_is'
    | 'date_before'
    | 'date_after'
    | 'date_within'
    | 'checked'
    | 'unchecked'
    | 'is_set'
    | 'is_empty'
    | 'raw'

export interface NotesRow {
    prop: string
    op: NotesOp
    val: string
    type: PropType
}

export interface TaskFilters {
    status: 'open' | 'done' | 'all'
    /** Priority filter: "any" | one of highest|high|medium|low|lowest|none. */
    priority: string
    due: 'any' | 'overdue' | 'today' | 'week' | 'has'
    recurring: 'any' | 'yes' | 'no'
    /** Sort key: "" (none) | priority|due|scheduled|start|done|created|cancelled|description. */
    sortKey: string
    sortReverse: boolean
    from?: string
    /** DSL leaves the parser could not reverse into the preset controls, kept verbatim. */
    rawWhere?: string
    /** A tasks block's own `sort:` line, kept as written. The builder has no control for it. */
    viewSort?: SortSpec[]
    /** A tasks block's own `where:` line, kept the same way. */
    viewWhere?: string
}

export interface BuilderState {
    source: BuilderSource
    view: ViewType
    limit?: number
    group?: string
    sort?: SortSpec[]
    notes: {
        connective: 'and' | 'or'
        rows: NotesRow[]
        /** A whole `where` expression the parser couldn't reverse into rows, kept verbatim. */
        rawWhere?: string
    }
    baseRef?: string
    baseWhere?: string
    /** Whether a base source's `view:` is written in the block. `true`: the block names its layout,
     *  so `view` is written back even when it is `table`. `false`: the block draws the referenced
     *  base's own layout, so no `view:` is written and `view` only shows that layout. Unset: a state
     *  built before this was tracked, written as before (any layout but `table`). */
    layoutGiven?: boolean
    /** How the block says its view is shown (title, frame, gauge and the like). The builder has no
     *  controls for these; it writes back what the block had. */
    look?: PartOptions
    tasks: TaskFilters
}

/** Step-1 alias: the design names this type both ways. They are identical. */
export type QueryBuilderState = BuilderState

export function defaultTaskFilters(): TaskFilters {
    return {
        status: 'all',
        priority: 'any',
        due: 'any',
        recurring: 'any',
        sortKey: '',
        sortReverse: false,
    }
}

export function defaultBuilderState(): BuilderState {
    return {
        source: 'notes',
        view: 'table',
        notes: { connective: 'and', rows: [] },
        tasks: defaultTaskFilters(),
    }
}

// ---------------------------------------------------------------------------------------
// Shared: config-vs-flat detection (identical test to queryBlock.ts / parse.ts)
// ---------------------------------------------------------------------------------------

/** A block body is a FULL INLINE CONFIG (not a flat spec) when it has a top-level
 *  views:/filters:/formulas:/properties:/schema:/source: key. Mirrors the detection
 *  used by the BaseView render host so the builder and the renderer agree. */
export function looksLikeBaseConfig(body: string): boolean {
    return /^(views|filters|formulas|properties|schema|source)\s*:/m.test(body)
}

// ---------------------------------------------------------------------------------------
// Notes: compile one (prop, op, val) row -> a single Bases expression leaf
// ---------------------------------------------------------------------------------------

/** A bare number literal if `v` parses as a finite number, else a JSON string literal. */
function numOrStr(v: string): string {
    const n = Number(v)
    return v.trim() !== '' && Number.isFinite(n) ? String(n) : JSON.stringify(v)
}

/** Resolve a date preset / literal to a Bases date expression (RHS of a date comparison).
 *    today | today+Nd | today-Nd | YYYY-MM-DD  ->  today() | today() + "Nd" | date("YYYY-MM-DD")
 *  Anything else is wrapped as a string literal date. */
function dateRhs(v: string): string {
    const s = v.trim()
    if (s === '' || s === 'today') return 'today()'
    const rel = s.match(/^today\s*([+-])\s*(\d+)\s*d$/i)
    if (rel) return `today() ${rel[1]} ${JSON.stringify(`${rel[2]}d`)}`
    return `date(${JSON.stringify(s)})`
}

/** The property side of a date comparison. Beside `today()` it is the bare property, whose date is
 *  its local midnight as `today()` is. Beside `date("…")` it goes through `date()` too, so both days
 *  are read the same way in every time zone. */
function dateLhs(prop: string, rhs: string): string {
    return rhs.startsWith('today()') ? prop : `date(${prop})`
}

function dateCompare(prop: string, op: '<' | '>=', val: string): string {
    const rhs = dateRhs(val)
    return `${dateLhs(prop, rhs)} ${op} ${rhs}`
}

/** `src` with `date(prop)` beside `today()` written as the bare property, as `dateCompare` writes it. */
export const plainTodayDates = (src: string) =>
    src.replace(/\bdate\(\s*([\w.]+)\s*\)(?=\s*(?:<|>=)\s*today\(\))/g, '$1')

/** Compile a single notes filter row to one Bases-expression leaf (NO surrounding parens). */
export function compileNotesRow(row: NotesRow): string {
    if (row.op === 'raw') return row.val.trim()
    const p = row.prop
    switch (row.op) {
        case 'equals':
            return `${p} == ${row.type === 'number' ? numOrStr(row.val) : JSON.stringify(row.val)}`
        case 'not_equals':
            return `${p} != ${row.type === 'number' ? numOrStr(row.val) : JSON.stringify(row.val)}`
        case 'gt':
            return `${p} > ${numOrStr(row.val)}`
        case 'gte':
            return `${p} >= ${numOrStr(row.val)}`
        case 'lt':
            return `${p} < ${numOrStr(row.val)}`
        case 'lte':
            return `${p} <= ${numOrStr(row.val)}`
        case 'contains':
            return `${p}.contains(${JSON.stringify(row.val)})`
        case 'starts_with':
            return `${p}.startsWith(${JSON.stringify(row.val)})`
        case 'ends_with':
            return `${p}.endsWith(${JSON.stringify(row.val)})`
        case 'matches':
            return `${p}.matches(${JSON.stringify(row.val)})`
        case 'has_tag':
            return `file.hasTag(${JSON.stringify(row.val)})`
        case 'not_tag':
            return `!file.hasTag(${JSON.stringify(row.val)})`
        case 'in_folder':
            return `file.inFolder(${JSON.stringify(row.val)})`
        case 'folder_is':
            return `file.folder == ${JSON.stringify(row.val)}`
        case 'date_before':
            return dateCompare(p, '<', row.val)
        case 'date_after':
            return dateCompare(p, '>=', row.val)
        case 'date_within':
            // within N days = >= today() AND < today()+Nd, expressed as one leaf via &&.
            return `${p} >= today() && ${p} < today() + ${JSON.stringify(`${Number(row.val) || 0}d`)}`
        case 'checked':
            return p
        case 'unchecked':
            return `!${p}`
        case 'is_set':
            return p
        case 'is_empty':
            return `!${p}`
        default:
            return row.val.trim()
    }
}

/** A half-filled row: a valued operator with no value, or a raw row with no text. Twin of
 *  `filterForm.isIncomplete` (which takes a FilterRow, not a NotesRow) — keep the rule in step. */
function notesRowIncomplete(row: NotesRow): boolean {
    if (row.op === 'raw') return row.val.trim() === ''
    return !VALUELESS.has(row.op) && row.val.trim() === ''
}

/** Compile the notes filter rows (+ connective) to a single `where` expression, or "" if none.
 *  Incomplete rows are dropped, not emitted as `x == ""`. A `rawWhere` overrides the rows
 *  entirely (the un-reversible advanced field wins). */
export function compileNotesWhere(notes: BuilderState['notes']): string {
    if (notes.rawWhere && notes.rawWhere.trim()) return notes.rawWhere.trim()
    const leaves = notes.rows
        .filter(r => !notesRowIncomplete(r))
        .map(compileNotesRow).filter(l => l.trim() !== '')
    if (leaves.length === 0) return ''
    if (leaves.length === 1) return leaves[0]
    const join = notes.connective === 'or' ? ' || ' : ' && '
    return leaves.map(l => `(${l})`).join(join)
}

// ---------------------------------------------------------------------------------------
// Tasks: compile TaskFilters -> Obsidian-Tasks DSL leaves
// ---------------------------------------------------------------------------------------

/** Compile TaskFilters to an array of DSL leaves (filters first, then sort). The flat `tasks:`
 *  value is a single line, so callers join filter leaves with ` AND ` (translateTaskDsl tokenizes a
 *  line on ` AND `/` OR `). */
export function compileTaskLeaves(tf: TaskFilters): string[] {
    const leaves: string[] = []
    if (tf.status === 'open') leaves.push('not done')
    else if (tf.status === 'done') leaves.push('done')

    if (tf.priority && tf.priority !== 'any')
        leaves.push(`priority is ${tf.priority}`)

    switch (tf.due) {
        case 'overdue':
            leaves.push('due before today')
            break
        case 'today':
            leaves.push('due today')
            break
        case 'week':
            leaves.push('due before 7 days from now')
            break
        case 'has':
            // "has a due date" = a date after the dawn of time.
            leaves.push('due after 1900-01-01')
            break
    }

    if (tf.recurring === 'yes') leaves.push('is recurring')
    else if (tf.recurring === 'no') leaves.push('is not recurring')

    if (tf.rawWhere && tf.rawWhere.trim()) leaves.push(tf.rawWhere.trim())

    // NOTE: `sort by …` is intentionally NOT a filter leaf — it must land on its OWN line (emitted by
    // buildQueryBlockBody as a block scalar), since translateTaskDsl only honors a sort as a whole line.
    return leaves
}

/** The `sort by <key>[ reverse]` Tasks-DSL line for a task filter set, or "" when no sort. */
function taskSortLine(tf: TaskFilters): string {
    return tf.sortKey
        ? `sort by ${tf.sortKey}${tf.sortReverse ? ' reverse' : ''}`
        : ''
}

// ---------------------------------------------------------------------------------------
// build(): BuilderState -> the ```query block body (NO fences)
// ---------------------------------------------------------------------------------------

/** Strip a trailing newline that yaml.stringify always appends so the body fits tightly between
 *  the fences (renderBlockToMarkdown re-adds the surrounding newlines). */
function trimYaml(s: string): string {
    return s.replace(/\n+$/, '')
}

/** The flat spec's `sort: a desc, b` line, or "" with no usable key. */
function flatSortLine(sort: SortSpec[] | undefined): string {
    const keys = (sort ?? [])
        .filter(s => s.property)
        .map(({ property, direction }) => {
            // The parser reads a bare key as one word, so any other name is quoted.
            const name = /[\s,"]|^(desc|reverse)$/i.test(property)
                ? JSON.stringify(property)
                : property
            return direction === 'DESC' ? `${name} desc` : name
        })
    return keys.length ? `sort: ${keys.join(', ')}` : ''
}

/** The flat spec's `where:` line, as a block scalar when the expression spans lines. */
function flatWhereLine(where: string): string {
    return where.includes('\n')
        ? `where: |-\n${where.replace(/^/gm, '  ')}`
        : `where: ${where}`
}

export function buildQueryBlockBody(state: BuilderState): string {
    if (
        state.source === 'notes' ||
        state.source === 'files' ||
        state.source === 'links'
    ) {
        const where = compileNotesWhere(state.notes)
        const config: Record<string, unknown> = {
            source: where ? `${state.source} where ${where}` : state.source,
            view: state.view,
        }
        if (state.sort && state.sort.length) config.sort = state.sort
        if (state.group) config.groupBy = { property: state.group }
        if (state.limit != null) config.limit = state.limit
        Object.assign(config, state.look)
        return trimYaml(yamlStringify(config))
    }

    if (state.source === 'tasks') {
        const lines: string[] = []
        const filters = compileTaskLeaves(state.tasks).join(' AND ')
        const sortLine = taskSortLine(state.tasks)
        if (sortLine) {
            // A sort needs its own DSL line, so emit a multi-line `tasks:` block scalar (filters AND-joined
            // on one line, `sort by …` on the next). parseQueryBlock reads block scalars; translateTaskDsl then
            // honors the sort (incl. rank-aware `sort by priority`, which a view-level sort can't replicate).
            lines.push('tasks: |-')
            if (filters) lines.push(`  ${filters}`)
            lines.push(`  ${sortLine}`)
        } else {
            lines.push(`tasks: ${filters}`.trimEnd())
        }
        if (state.tasks.from) lines.push(`from: ${state.tasks.from}`)
        if (state.view && state.view !== 'list')
            lines.push(`view: ${state.view}`)
        if (state.tasks.viewWhere)
            lines.push(flatWhereLine(state.tasks.viewWhere))
        const sorted = flatSortLine(state.tasks.viewSort)
        if (sorted) lines.push(sorted)
        if (state.group) lines.push(`group: ${state.group}`)
        if (state.limit != null) lines.push(`limit: ${state.limit}`)
        lines.push(...lookLines(state.look))
        return lines.join('\n')
    }

    // source === "base"
    const lines: string[] = []
    lines.push(`of: ${state.baseRef ?? ''}`.trimEnd())
    const where = state.baseWhere?.trim() || compileNotesWhere(state.notes)
    if (where) lines.push(flatWhereLine(where))
    const writeView =
        state.layoutGiven === undefined
            ? !!state.view && state.view !== 'table'
            : state.layoutGiven && !!state.view
    if (writeView) lines.push(`view: ${state.view}`)
    const sorted = flatSortLine(state.sort)
    if (sorted) lines.push(sorted)
    if (state.group) lines.push(`group: ${state.group}`)
    if (state.limit != null) lines.push(`limit: ${state.limit}`)
    lines.push(...lookLines(state.look))
    return lines.join('\n')
}

const lookLines = (look: PartOptions | undefined): string[] =>
    Object.entries(look ?? {}).map(([k, v]) => flatPartLine(k, v))

// ---------------------------------------------------------------------------------------
// parse(): block body -> BuilderState (best-effort, fails OPEN to a raw field)
// ---------------------------------------------------------------------------------------

const TASK_PRIORITIES = ['highest', 'high', 'medium', 'low', 'lowest', 'none']
const TASK_SORT_KEYS = [
    'priority',
    'due',
    'scheduled',
    'start',
    'done',
    'created',
    'cancelled',
    'description',
]

/** Reverse a single Tasks DSL leaf into a TaskFilters mutation. Returns true if recognized. */
function applyTaskLeaf(leaf: string, tf: TaskFilters): boolean {
    const s = leaf.trim()
    const lc = s.toLowerCase()
    if (lc === 'not done') {
        tf.status = 'open'
        return true
    }
    if (lc === 'done') {
        tf.status = 'done'
        return true
    }
    let m = lc.match(/^priority is (highest|high|medium|low|lowest|none)$/)
    if (m && TASK_PRIORITIES.includes(m[1])) {
        tf.priority = m[1]
        return true
    }
    if (lc === 'due before today') {
        tf.due = 'overdue'
        return true
    }
    if (lc === 'due today') {
        tf.due = 'today'
        return true
    }
    if (lc === 'due before 7 days from now' || lc === 'due before in 7 days') {
        tf.due = 'week'
        return true
    }
    if (lc === 'due after 1900-01-01') {
        tf.due = 'has'
        return true
    }
    if (lc === 'is recurring') {
        tf.recurring = 'yes'
        return true
    }
    if (lc === 'is not recurring') {
        tf.recurring = 'no'
        return true
    }
    m = lc.match(/^sort by (\w+)(?: (reverse))?$/)
    if (m && TASK_SORT_KEYS.includes(m[1])) {
        tf.sortKey = m[1]
        tf.sortReverse = !!m[2]
        return true
    }
    return false
}

/** Coerce a parsed-block view string into a valid ViewType (default "table"). */
function asView(v: unknown, fallback: ViewType): ViewType {
    return typeof v === 'string' && (VIEW_TYPES as string[]).includes(v)
        ? (v as ViewType)
        : fallback
}

/** Flatten a same-op binary tree (`a && b && c`) into its leaf nodes; `null` if the op differs. */
function flattenSameOp(expr: Expr, op: string): Expr[] | null {
    if (expr.type === 'binary' && (expr.op === '&&' || expr.op === '||')) {
        if (expr.op !== op) return null
        const left = flattenSameOp(expr.left, op)
        const right = flattenSameOp(expr.right, op)
        if (!left || !right) return null
        return [...left, ...right]
    }
    return [expr]
}

function strLit(e: Expr): string | null {
    return e.type === 'str' ? e.value : null
}

/** Reverse a single Bases-expression leaf into a NotesRow; null if unrecognized. */
export function leafToRow(expr: Expr): NotesRow | null {
    const mk = (
        prop: string,
        op: NotesOp,
        val: string,
        type: PropType,
    ): NotesRow => ({ prop, op, val, type })

    // file.hasTag("x")  /  !file.hasTag("x")
    if (expr.type === 'unary' && expr.op === '!') {
        const inner = expr.operand
        if (
            inner.type === 'call' &&
            inner.callee.type === 'member' &&
            inner.callee.name === 'hasTag'
        ) {
            const a = strLit(inner.args[0] ?? ({} as Expr))
            if (a != null) return mk('tags', 'not_tag', a, 'tag')
        }
        // !ident  -> is_empty (a bare property unset / falsy)
        if (inner.type === 'ident')
            return mk(inner.name, 'is_empty', '', 'string')
        if (inner.type === 'member') {
            const mp = memberPath(inner)
            if (mp != null) return mk(mp, 'is_empty', '', 'string')
        }
        return null
    }

    if (expr.type === 'call' && expr.callee.type === 'member') {
        const method = expr.callee.name
        const obj = expr.callee.object
        const arg = strLit(expr.args[0] ?? ({} as Expr))
        if (method === 'hasTag' && arg != null)
            return mk('tags', 'has_tag', arg, 'tag')
        if (method === 'inFolder' && arg != null)
            return mk('file.folder', 'in_folder', arg, 'string')
        if (arg == null) return null
        const prop = obj.type === 'ident' ? obj.name : memberPath(obj)
        if (prop == null) return null
        if (method === 'contains') return mk(prop, 'contains', arg, 'string')
        if (method === 'startsWith')
            return mk(prop, 'starts_with', arg, 'string')
        if (method === 'endsWith') return mk(prop, 'ends_with', arg, 'string')
        if (method === 'matches') return mk(prop, 'matches', arg, 'string')
        return null
    }

    if (expr.type === 'binary') {
        const { op, left, right } = expr
        // prop </>= today()…, and date(prop) </>= <any date rhs>
        const inDate =
            left.type === 'call' &&
            left.callee.type === 'ident' &&
            left.callee.name === 'date'
        const rhs = dateRhsToVal(right)
        if (inDate || /^today([+-]\d+d)?$/.test(rhs ?? '')) {
            const inner = inDate ? left.args[0] : left
            const prop =
                inner?.type === 'ident'
                    ? inner.name
                    : inner?.type === 'member'
                      ? memberPath(inner)
                      : null
            if (prop) {
                if (op === '<' && rhs != null)
                    return mk(prop, 'date_before', rhs, 'date')
                if (op === '>=' && rhs != null)
                    return mk(prop, 'date_after', rhs, 'date')
            }
        }
        const lProp =
            left.type === 'ident'
                ? left.name
                : left.type === 'member'
                  ? memberPath(left)
                  : null
        if (lProp == null) return null
        // file.folder == "x"
        if (lProp === 'file.folder' && op === '==' && right.type === 'str') {
            return mk('file.folder', 'folder_is', right.value, 'string')
        }
        const rv = scalarToVal(right)
        if (rv == null) return null
        const type: PropType = right.type === 'num' ? 'number' : 'string'
        switch (op) {
            case '==':
                return mk(lProp, 'equals', rv, type)
            case '!=':
                return mk(lProp, 'not_equals', rv, type)
            case '>':
                return mk(lProp, 'gt', rv, 'number')
            case '>=':
                return mk(lProp, 'gte', rv, 'number')
            case '<':
                return mk(lProp, 'lt', rv, 'number')
            case '<=':
                return mk(lProp, 'lte', rv, 'number')
        }
    }

    // bare ident  -> is_set (a property is truthy / present)
    if (expr.type === 'ident') return mk(expr.name, 'is_set', '', 'string')
    if (expr.type === 'member') {
        const mp = memberPath(expr)
        if (mp != null) return mk(mp, 'is_set', '', 'string')
    }

    return null
}

/** Reconstruct a dotted member path (`file.folder`) from a pure ident/member chain.
 *  Returns null when the chain bottoms out at anything else (a call, index, …) so a
 *  chained expression like `items.filter(...).length` is treated as unrecognized. */
function memberPath(e: Expr): string | null {
    if (e.type === 'ident') return e.name
    if (e.type === 'member') {
        const base = memberPath(e.object)
        return base == null ? null : `${base}.${e.name}`
    }
    return null
}

/** A scalar RHS (string/number/bool) -> its display value string, else null. */
function scalarToVal(e: Expr): string | null {
    if (e.type === 'str') return e.value
    if (e.type === 'num') return String(e.value)
    if (e.type === 'bool') return String(e.value)
    return null
}

/** Reverse a date-comparison RHS back to a preset/literal value string. */
function dateRhsToVal(e: Expr): string | null {
    if (
        e.type === 'call' &&
        e.callee.type === 'ident' &&
        e.callee.name === 'today'
    )
        return 'today'
    if (
        e.type === 'call' &&
        e.callee.type === 'ident' &&
        e.callee.name === 'date'
    ) {
        const a = e.args[0]
        // Text the row's own value spelling would read as today() is not a day to compare with.
        return a?.type === 'str' && !dateRhs(a.value).startsWith('today()') ? a.value : null
    }
    // today() ± "Nd"
    if (e.type === 'binary' && (e.op === '+' || e.op === '-')) {
        if (
            e.left.type === 'call' &&
            e.left.callee.type === 'ident' &&
            e.left.callee.name === 'today'
        ) {
            const amt = e.right.type === 'str' ? /^(\d+)d$/.exec(e.right.value) : null
            if (amt) return `today${e.op}${amt[1]}d`
        }
    }
    return null
}

/** Reverse a whole `where` expression into rows + connective. On any mixed/unrecognized shape,
 *  set `rawWhere` and leave rows empty (fail open). */
function reverseWhere(where: string): BuilderState['notes'] {
    const empty: BuilderState['notes'] = { connective: 'and', rows: [] }
    if (!where.trim()) return empty
    let ast: Expr
    try {
        ast = parseExpr(where)
    } catch {
        return { connective: 'and', rows: [], rawWhere: where.trim() }
    }
    // A single top-level binary && / || splits into same-op leaves; anything else is one leaf.
    let connective: 'and' | 'or' = 'and'
    let leaves: Expr[]
    if (ast.type === 'binary' && (ast.op === '&&' || ast.op === '||')) {
        connective = ast.op === '||' ? 'or' : 'and'
        const flat = flattenSameOp(ast, ast.op)
        if (!flat)
            return { connective: 'and', rows: [], rawWhere: where.trim() }
        leaves = flat
    } else {
        leaves = [ast]
    }
    const rows: NotesRow[] = []
    for (const leaf of leaves) {
        const row = leafToRow(leaf)
        if (!row) return { connective: 'and', rows: [], rawWhere: where.trim() }
        rows.push(row)
    }
    // date_within compiles to `P >= today() && P < today()+"Nd"` — a single leaf with an
    // inner `&&` that flattenSameOp splits into a date_after+date_before pair. Re-fuse that consecutive
    // pair so a "within N days" control round-trips as one row instead of degrading into two.
    return {
        connective,
        rows: connective === 'and' ? coalesceDateWithin(rows) : rows,
    }
}

/** Merge a consecutive `[date_after P "today", date_before P "today+Nd"]` pair (how date_within
 *  compiles + flattens) back into one `date_within` row. */
function coalesceDateWithin(rows: NotesRow[]): NotesRow[] {
    const out: NotesRow[] = []
    for (let i = 0; i < rows.length; i++) {
        const a = rows[i]
        const b = rows[i + 1]
        const m = b && /^today\+(\d+)d$/.exec(b.val)
        if (
            a.op === 'date_after' &&
            a.val === 'today' &&
            b &&
            b.op === 'date_before' &&
            b.prop === a.prop &&
            m
        ) {
            out.push({
                prop: a.prop,
                op: 'date_within',
                val: m[1],
                type: 'date',
            })
            i++ // consumed b
        } else {
            out.push(a)
        }
    }
    return out
}

export function parseQueryBlockBody(body: string): BuilderState {
    const state = defaultBuilderState()
    const trimmed = body.trim()
    if (!trimmed) return state

    // ---- FULL INLINE CONFIG (notes) ----
    if (looksLikeBaseConfig(body)) {
        state.source = 'notes'
        let config: Record<string, unknown> | undefined
        try {
            config = yamlParse(body) as Record<string, unknown>
        } catch {
            config = undefined
        }
        if (config) {
            const src = config.source
            if (typeof src === 'string') {
                const m = src.trim().match(/^(notes|files|links)(?:\s+where\s+([\s\S]+))?$/i)
                if (m) {
                    state.source = m[1].toLowerCase() as 'notes' | 'files' | 'links'
                    state.notes = reverseWhere(m[2] ?? '')
                }
                else
                    state.notes = {
                        connective: 'and',
                        rows: [],
                        rawWhere: src.trim(),
                    }
            }
            // Flat keys, with a legacy `views:` list's first entry as the fallback.
            const legacy = legacyView(config) ?? {}
            const view: Record<string, unknown> = { ...legacy, ...config }
            state.view = asView(
                typeof config.view === 'string' ? config.view : legacy.type,
                'table',
            )
            if (Array.isArray(view.sort)) state.sort = view.sort as SortSpec[]
            const gb = view.groupBy as { property?: string } | undefined
            if (gb && typeof gb.property === 'string') state.group = gb.property
            if (typeof view.limit === 'number') state.limit = view.limit
            const look = readPartOptions(config)
            if (Object.keys(look).length) state.look = look
        }
        return state
    }

    // ---- FLAT spec (tasks / base) ----
    const qb = parseQueryBlock(body)
    if (qb.source?.kind === 'base') {
        state.source = 'base'
        state.baseRef = qb.source.ref
        if (qb.where) state.baseWhere = qb.where
        if (qb.sort) state.sort = qb.sort
        state.view = asView(qb.as, 'table')
        state.layoutGiven = !!qb.layoutGiven
    } else if (qb.source?.kind === 'tasks') {
        state.source = 'tasks'
        const tf = defaultTaskFilters()
        if (qb.source.from) tf.from = qb.source.from
        if (qb.sort) tf.viewSort = qb.sort
        if (qb.where) tf.viewWhere = qb.where
        const dsl = qb.source.where ?? ''
        const unmatched: string[] = []
        // translateTaskDsl splits on lines AND on ` AND `/` OR ` within a line; mirror that.
        for (const line of dsl.split(/\r?\n/)) {
            for (const piece of line.split(/\s+(?:AND|OR)\s+/i)) {
                const p = piece.trim()
                if (!p) continue
                if (!applyTaskLeaf(p, tf)) unmatched.push(p)
            }
        }
        if (unmatched.length) tf.rawWhere = unmatched.join(' AND ')
        state.tasks = tf
        state.view = asView(qb.as, 'list')
    } else {
        // Neither of: nor tasks: — default to notes so the builder opens cleanly.
        state.source = 'notes'
        state.view = asView(qb.as, 'table')
    }
    if (qb.group) state.group = qb.group
    if (qb.limit != null) state.limit = qb.limit
    if (qb.part) state.look = qb.part
    return state
}

/** Whether the no-code builder can edit `body` WITHOUT dropping anything on save. The builder models
 *  exactly: a flat tasks/base spec, OR a notes inline-config with a fully-reversible `where` and only
 *  the view fields it knows (view/sort/groupBy/limit) — and NO top-level
 *  filters/formulas/properties/schema. A richer hand-authored config (a multi-entry legacy `views:`
 *  list, formulas, a structured filters tree, a tasks/base config form) is NOT representable; callers should hide the
 *  builder's edit affordance for it so the raw block is edited as source instead of being clobbered. */
export function isBuilderRepresentable(body: string): boolean {
    const trimmed = body.trim()
    if (!trimmed) return true
    // A calendar slice's keys (`days`, `only`, `look`) are set on its own bar, and an option that cannot
    // be read is not in the state: saving would delete either. The rest of a flat block round-trips.
    if (!looksLikeBaseConfig(body)) return !parseQueryBlock(body).days && !unreadFlatKeys(body).length
    let config: Record<string, unknown>
    try {
        config = yamlParse(body) as Record<string, unknown>
    } catch {
        return false
    }
    if (!config || typeof config !== 'object') return false
    // Only `source`, the flat view keys and a legacy single-entry `views` are modeled — any other
    // top-level key (filters/formulas/properties/schema) would be lost.
    for (const k of Object.keys(config))
        if (!['source', 'view', 'sort', 'groupBy', 'limit', 'views'].includes(k) && !(k in PART_KEYS))
            return false
    if (unreadPartKeys(config).length) return false
    const src = typeof config.source === 'string' ? config.source.trim() : ''
    const m = src.match(/^(?:notes|files|links)(?:\s+where\s+([\s\S]+))?$/i)
    if (!m) return false // tasks/base CONFIG form (builder emits those flat, so it can't round-trip a config one)
    if (m[1] && reverseWhere(m[1]).rawWhere) return false // a where the builder can't reverse into rows
    const views = Array.isArray(config.views)
        ? (config.views as Record<string, unknown>[])
        : []
    if (views.length > 1) return false // extra views would be dropped
    const v = views[0]
    if (v)
        for (const k of Object.keys(v))
            if (!['type', 'name', 'sort', 'groupBy', 'limit'].includes(k))
                return false
    return true
}
