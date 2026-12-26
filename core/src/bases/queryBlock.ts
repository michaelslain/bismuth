import type { QueryBlock, ViewType, SourceSpec, SortSpec } from './types'
import { SLICE_LOOKS, VIEW_TYPES } from './types'
import { readPartOptions, unquoted, unreadPartKeys } from './partOptions'

/**
 * Parse a flat ```query block body into a QueryBlock spec.
 *
 * A query references a base or runs a task query — it does NOT iterate notes itself
 * (that is a base's job, via `source: notes`). Keys:
 *   of:    [[Base]]                  -> render that base (follows the base's own source)
 *   tasks: <dsl>                     -> a task query (Tasks DSL; empty = all)
 *   from:  [[Base]]                  -> scope the task query to that base's notes
 *   view:  table|cards|list|kanban|map|calendar|flashcards   (default table; legacy alias `as:`)
 *   where: <expr>                    -> per-view filter
 *   sort:  <property>[ desc][, <property>[ desc]...]   -> sort keys, applied in order; a name with
 *          spaces or commas is written as a JSON string: "date read" desc
 *   group: <field>
 *   limit: <n>
 *   title:, toolbar:, frame:, max:, … -> how the view is shown (partOptions.ts)
 *   x:, y:, aggregate:, bin:          -> a chart's axes, over the base's own
 *   days:  <n>                       -> a calendar: only the next n days, from today (1 to 31)
 *   only:  <name>[, <name>...]       -> with days: event categories, or a task's folder or note
 *   look:  list | columns | hours    -> with days: how the days draw
 *   of:    [[A]], [[B]]              -> with days: several calendars together
 *
 * `of:` and `tasks:` are mutually exclusive; if both are present, `of:` wins.
 * With neither, source is undefined and the host renders an empty state.
 */
export function parseQueryBlock(src: string): QueryBlock {
    return readFlatKeys(flatKeys(src))
}

/** The option keys a flat block writes that drawing leaves out. */
export const unreadFlatKeys = (src: string): string[] => unreadPartKeys(plainValues(flatKeys(src)))

const plainValues = (kv: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.entries(kv).map(([k, v]) => [k, unquoted(v)]))

const flatKeys = (src: string): Record<string, string> =>
    Object.fromEntries(flatEntries(src).flatMap(e => (e.key ? [[e.key, e.value]] : [])))

/** Each written line of a flat block, a block scalar as one: its key (absent when the line has none,
 *  and drawing skips it), its value, and its 0-based line. */
export function flatEntries(src: string): { key?: string; value: string; line: number }[] {
    const entries: { key?: string; value: string; line: number }[] = []
    const lines = src.split('\n')
    const indentOf = (s: string): number =>
        s.length - s.replace(/^\s*/, '').length
    for (let idx = 0; idx < lines.length; idx++) {
        const raw = lines[idx]
        const l = raw.trim()
        if (!l) continue
        const line = idx
        const i = l.indexOf(':')
        if (i <= 0) {
            entries.push({ value: l, line })
            continue
        }
        const key = l.slice(0, i).trim()
        let val = l.slice(i + 1).trim()
        // YAML block scalar (`tasks: |-`): gather the following more-indented lines as a multi-LINE
        // value. The Tasks DSL needs `sort by …` on its own line (translateTaskDsl only honors a sort
        // that is a whole line, never inside an ` AND `-joined one), which a single-line value can't carry.
        if (/^[|>][+-]?$/.test(val)) {
            const keyIndent = indentOf(raw)
            const collected: string[] = []
            while (idx + 1 < lines.length) {
                const nx = lines[idx + 1]
                if (nx.trim() === '') {
                    collected.push('')
                    idx++
                    continue
                }
                if (indentOf(nx) <= keyIndent) break // dedent to the key's level ends the block
                collected.push(nx)
                idx++
            }
            const bodyIndents = collected.filter(s => s.trim()).map(indentOf)
            const strip = bodyIndents.length ? Math.min(...bodyIndents) : 0
            val = collected
                .map(s => s.slice(strip))
                .join('\n')
                .replace(/\n+$/, '')
        }
        entries.push({ key, value: val, line })
    }
    return entries
}

function readFlatKeys(kv: Record<string, string>): QueryBlock {
    let source: SourceSpec | undefined
    // Only a slice draws several bases at once.
    const refs = sliceDaysOf(kv) ? sliceRefs(kv.of) : []
    if (kv.of) {
        source = { kind: 'base', ref: refs[0] ?? kv.of }
    } else if ('tasks' in kv) {
        source = { kind: 'tasks' }
        if (kv.tasks) source.where = kv.tasks
        if (kv.from) source.from = kv.from
    }

    // `view:` is the current render-mode key; `as:` is the legacy spelling. A tasks
    // query defaults to a checkbox list; everything else to a table.
    const mode = kv.view ?? kv.as
    const layoutGiven = (VIEW_TYPES as string[]).includes(mode)
    const as = layoutGiven
        ? (mode as ViewType)
        : source?.kind === 'tasks'
          ? 'list'
          : 'table'
    // `sort: note.due desc, note.priority` -> a SortSpec per comma-separated key, each
    // with an optional trailing desc/reverse. A key is words separated by whitespace;
    // after stripping ONE trailing direction word, exactly one word must remain, and it
    // must not itself be a direction word — otherwise the whole key is malformed and
    // DROPPED rather than kept as a spec that sorts by a field that cannot exist:
    //   "desc"                  -> no property at all (just the direction word)
    //   "note.due desc reverse" -> two direction words; which one did the author mean?
    const parseSortKey = (part: string): SortSpec | null => {
        const quoted = /^("(?:[^"\\]|\\.)*")(?:\s+(desc|reverse))?$/i.exec(part)
        if (quoted) {
            try {
                const property = JSON.parse(quoted[1]) as string
                return { property, direction: quoted[2] ? 'DESC' : 'ASC' }
            } catch {
                return null
            }
        }
        const words = part.split(/\s+/).filter(Boolean)
        if (words.length === 0) return null
        const isDir = (w: string) => /^(desc|reverse)$/i.test(w)
        const last = words[words.length - 1]
        const direction = isDir(last) ? 'DESC' : 'ASC'
        const propWords = isDir(last) ? words.slice(0, -1) : words
        if (propWords.length !== 1 || isDir(propWords[0])) return null
        return { property: propWords[0], direction }
    }
    const parsedSort = kv.sort
        ? // Commas separate keys, except inside a quoted name.
          splitCommas(kv.sort)
              .map(parseSortKey)
              .filter((s): s is SortSpec => s !== null)
        : []
    const sort: SortSpec[] | undefined = parsedSort.length ? parsedSort : undefined

    const part = readPartOptions(plainValues(kv))

    return {
        source,
        as,
        ...(layoutGiven ? { layoutGiven: true as const } : {}),
        where: kv.where || undefined,
        sort,
        group: kv.group || undefined,
        limit: kv.limit ? Number(kv.limit) : undefined,
        ...(Object.keys(part).length ? { part } : {}),
        ...sliceKeys(kv, refs),
    }
}

type SliceKeys = Pick<QueryBlock, 'days' | 'only' | 'look' | 'with'>

/** The keys of a calendar slice. `days:` (a whole number, 1 to 31) makes the block one; without it
 *  the others mean nothing. `refs` is what `of:` names. */
function sliceKeys(kv: Record<string, string>, refs: string[]): SliceKeys {
    const days = sliceDaysOf(kv)
    if (!days) return {}
    const only = parseNames(kv.only ?? '')
    const look = SLICE_LOOKS.find(l => l === kv.look?.toLowerCase())
    return {
        days,
        ...(only.length ? { only } : {}),
        ...(look ? { look } : {}),
        ...(refs.length > 1 ? { with: refs.slice(1) } : {}),
    }
}

/** The parts of a comma-separated value. A comma inside a quoted name is part of the name. */
export function splitCommas(value: string): string[] {
    return (value.match(/(?:"(?:[^"\\]|\\.)*"|[^,])+/g) ?? []).map(s => s.trim()).filter(Boolean)
}

/** The names of an `only:` value. */
function parseNames(value: string): string[] {
    return splitCommas(value).map(name => {
        if (!/^".*"$/.test(name)) return name
        try {
            return JSON.parse(name) as string
        } catch {
            return name
        }
    })
}

/** The `only:` value that names `names`: one holding a comma or a quote is quoted. */
export function namesValue(names: string[]): string {
    return names.map(n => (/[",]/.test(n) ? JSON.stringify(n) : n)).join(', ')
}

function sliceDaysOf(kv: Record<string, string>): number | undefined {
    const days = Number(kv.days)
    return Number.isInteger(days) && days >= 1 && days <= 31 ? days : undefined
}

/** The calendars a slice's `of:` names: every `[[link]]`, or the whole value when it holds none. */
function sliceRefs(of: string | undefined): string[] {
    return of ? [...new Set(of.match(/\[\[[^\]]+\]\]/g) ?? [of])] : []
}
